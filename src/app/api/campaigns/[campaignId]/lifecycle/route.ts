import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiCampaignUser } from "@/lib/auth/api-user";
import {
  getLocalCampaign,
  updateLocalCampaign,
  recordLocalCampaignStatusAudit,
  type LocalCampaign,
} from "@/lib/campaigns/storage";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlLiteral } from "@/lib/salesforce/field-map";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ campaignId: string }> };

const requestSchema = z.object({
  status: z.enum(["Planned", "Pending", "Completed"]),
  completedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

function textField(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function isValidCalendarDate(value: string): boolean {
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function isOwnerInScope(ownerId: string, access: NonNullable<Awaited<ReturnType<typeof apiCampaignUser>>["access"]>) {
  return Boolean(access.visibility.allOrg) || access.visibility.ownerSalesforceUserIds.includes(ownerId);
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-status-update");
  if (auth.response || !auth.user || !auth.access) {
    return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const { campaignId } = await context.params;
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Choose Planned, Pending or Completed." }, { status: 400 });
  }

  const requestedStatus = parsed.data.status;
  const completedOn = parsed.data.completedOn;
  if (requestedStatus === "Completed" && (!completedOn || !isValidCalendarDate(completedOn))) {
    return NextResponse.json({ error: "A valid completion date is required when completing a campaign." }, { status: 400 });
  }

  try {
    const client = await SalesforceClient.forUser(auth.user.id);
    const describe = await client.describeObject("Campaign");
    const fields = new Map(describe.fields.map((field) => [field.name, field]));
    const statusField = fields.get("Status");
    const endDateField = fields.get("EndDate");
    const local = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    const salesforceCampaignId = local?.salesforceCampaignId ?? (local ? null : campaignId);
    if (!local && !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(campaignId)) {
      return NextResponse.json({ error: "Campaign was not found in your authorised scope." }, { status: 404 });
    }

    const isExistingSalesforceRecord = Boolean(salesforceCampaignId);
    const canSetStatus = isExistingSalesforceRecord
      ? Boolean(describe.updateable && statusField?.updateable)
      : Boolean(local && describe.createable && statusField?.createable);
    const canSetEndDate = isExistingSalesforceRecord
      ? Boolean(describe.updateable && endDateField?.updateable)
      : Boolean(local && describe.createable && endDateField?.createable);
    if (!canSetStatus) {
      return NextResponse.json({
        error: "Your Salesforce user cannot set Campaign Status. Existing campaigns require Campaign Edit permission; unsynced Campaign Manager drafts require Campaign Create permission.",
      }, { status: 403 });
    }
    if (requestedStatus === "Completed" && !canSetEndDate) {
      return NextResponse.json({
        error: "Your Salesforce user cannot set Campaign End Date. The End Date field must be createable for an unsynced draft or updateable for an existing Salesforce Campaign.",
      }, { status: 403 });
    }

    const allowedStatuses = (statusField?.picklistValues ?? [])
      .filter((option) => option.active)
      .map((option) => option.value);
    const statusValue = allowedStatuses.find((value) => value.toLowerCase() === requestedStatus.toLowerCase());
    if (!statusValue) {
      const available = allowedStatuses.length ? allowedStatuses.join(", ") : "no active status values";
      return NextResponse.json({
        error: `"${requestedStatus}" is not an active Campaign Status in Salesforce. Available values: ${available}. Add the required value in Salesforce Setup → Object Manager → Campaign → Fields & Relationships → Status.`,
      }, { status: 400 });
    }

    let previousStatus: string | null = null;
    let persistence: "SALESFORCE" | "LOCAL_UNTIL_SYNC" = "SALESFORCE";

    if (salesforceCampaignId) {
      if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(salesforceCampaignId)) {
        return NextResponse.json({ error: "Invalid Salesforce Campaign ID." }, { status: 400 });
      }
      const existing = await client.query<SfRecord>(
        "SELECT Id, OwnerId, Status FROM Campaign WHERE Id = " + soqlLiteral(salesforceCampaignId) + " LIMIT 1",
      );
      const record = existing.records[0];
      if (!record) return NextResponse.json({ error: "Salesforce Campaign was not found or is not visible to your Salesforce user." }, { status: 404 });
      const ownerId = textField(record.OwnerId);
      if (!ownerId || !isOwnerInScope(ownerId, auth.access)) {
        return NextResponse.json({ error: "You do not have Campaign Manager hierarchy access to this campaign." }, { status: 403 });
      }
      previousStatus = textField(record.Status);
      const values: Record<string, unknown> = {
        Status: statusValue,
        EndDate: requestedStatus === "Completed" ? completedOn : null,
      };
      if (requestedStatus !== "Completed" && endDateField && !endDateField.nillable) {
        delete values.EndDate;
      }
      await client.updateRecord("Campaign", salesforceCampaignId, values);
    } else if (local) {
      // A locally saved Campaign Manager draft without a Salesforce Campaign ID
      // keeps the chosen fields and sends them when the first sync creates the record.
      persistence = "LOCAL_UNTIL_SYNC";
      previousStatus = textField(local.salesforceFields.Status);
    } else {
      return NextResponse.json({ error: "Campaign was not found in your authorised scope." }, { status: 404 });
    }

    if (local) {
      const updated = await updateLocalCampaign(
        local.id,
        auth.user.salesforceOrgId,
        auth.access.visibility,
        (current: LocalCampaign) => ({
          ...current,
          salesforceFields: {
            ...current.salesforceFields,
            Status: statusValue,
            EndDate: requestedStatus === "Completed" ? completedOn : null,
          },
        }),
      );
      if (!updated) {
        return NextResponse.json({
          error: persistence === "SALESFORCE"
            ? "Salesforce was updated, but the local Campaign Manager copy could not be refreshed. Refresh Reports before retrying."
            : "The local campaign could not be updated.",
          salesforceUpdated: persistence === "SALESFORCE",
        }, { status: 502 });
      }
      await recordLocalCampaignStatusAudit(
        updated,
        auth.user.salesforceUserId,
        previousStatus,
        statusValue,
        requestedStatus === "Completed" ? completedOn ?? null : null,
      );
    }

    return NextResponse.json({
      campaignId,
      salesforceCampaignId,
      status: statusValue,
      endDate: requestedStatus === "Completed" ? completedOn : null,
      persistence,
      message: persistence === "SALESFORCE"
        ? "Campaign status updated in Salesforce."
        : "Status saved locally and will be applied when the campaign is first synced to Salesforce.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign status could not be updated.",
    }, { status: 502 });
  }
}
