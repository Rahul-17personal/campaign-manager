import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, updateLocalCampaign } from "@/lib/campaigns/storage";
import { validateCallCampaignSelection } from "@/lib/campaigns/validate-call-selection";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return '"' + text.replace(/"/g, '""') + '"';
}

function safeFilename(value: string) {
  return value.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "calling-campaign";
}

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-orum-export");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Calling campaign was not found." }, { status: 404 });
    if (campaign.channel !== "CALL") return NextResponse.json({ error: "Only Calling campaigns can be exported to Orum." }, { status: 409 });
    if (campaign.salesforceSyncStatus !== "COMPLETED" || !campaign.salesforceCampaignId) {
      return NextResponse.json({ error: "Sync the calling campaign to Salesforce before exporting it to Orum." }, { status: 409 });
    }

    const client = await SalesforceClient.forUser(auth.user.id);
    const validation = await validateCallCampaignSelection(
      client,
      campaign.contacts.map((contact) => contact.salesforceContactId),
      campaign.lookbackDays,
    );
    const eligibleById = new Map(validation.eligibleContacts.map((contact) => [contact.salesforceContactId, contact]));
    const excludedById = new Map(validation.excluded.map((contact) => [contact.id, contact]));

    const updated = await updateLocalCampaign(
      campaign.id,
      auth.user.salesforceOrgId,
      auth.access.visibility,
      (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => {
          const excluded = excludedById.get(contact.salesforceContactId);
          const fresh = eligibleById.get(contact.salesforceContactId);
          if (excluded) {
            return {
              ...contact,
              callStatus: contact.callStatus === "COMPLETED" ? "COMPLETED" : "SKIPPED",
              callResult: excluded.reasons.join(" ").slice(0, 800),
            };
          }
          if (fresh) {
            return {
              ...contact,
              mobilePhone: fresh.mobilePhone,
              callStatus: contact.callStatus === "SKIPPED" ? "NOT_STARTED" : contact.callStatus,
              callResult: contact.callStatus === "SKIPPED" ? null : contact.callResult,
            };
          }
          return contact;
        }),
      }),
    );
    if (!updated) throw new Error("Calling campaign disappeared from local storage.");

    const rows = validation.eligibleContacts.filter((contact) => {
      const saved = updated.contacts.find((item) => item.salesforceContactId === contact.salesforceContactId);
      return saved?.callStatus !== "COMPLETED" && saved?.callStatus !== "IN_PROGRESS";
    });

    if (!rows.length) {
      return NextResponse.json({
        error: "There are no uncalled Contacts to export. Refresh the call queue or create a new campaign.",
        excludedCount: validation.excluded.length,
        completedCount: updated.contacts.filter((contact) => contact.callStatus === "COMPLETED").length,
      }, { status: 409 });
    }

    const headers = [
      "First Name",
      "Last Name",
      "Name",
      "Company",
      "Industry",
      "Title",
      "Email",
      "Phone",
      "Mobile",
      "SalesforceContactId",
      "SalesforceAccountId",
      "SalesforceCampaignId",
      "CampaignManagerCampaignId",
      "Campaign Name",
    ];
    const values = rows.map((contact) => [
      contact.firstName ?? "",
      contact.lastName ?? "",
      [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
      contact.accountName ?? "",
      contact.accountIndustry ?? "",
      contact.title ?? "",
      contact.email,
      "",
      contact.mobilePhone,
      contact.salesforceContactId,
      contact.salesforceAccountId ?? "",
      campaign.salesforceCampaignId,
      campaign.id,
      campaign.name,
    ]);
    const csv = [headers, ...values].map((row) => row.map(csvCell).join(",")).join("\r\n");
    log("info", "Orum CSV export created", {
      campaignId,
      salesforceUserId: auth.user.salesforceUserId,
      exportedCount: rows.length,
      excludedCount: validation.excluded.length,
    });

    return new NextResponse("\uFEFF" + csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="' + safeFilename(campaign.name) + '-orum.csv"',
        "Cache-Control": "no-store",
        "X-Orum-Export-Count": String(rows.length),
        "X-Orum-Excluded-Count": String(validation.excluded.length),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Orum export could not be created.";
    log("error", "Orum CSV export failed", { campaignId, salesforceUserId: auth.user.salesforceUserId, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
