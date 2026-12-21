import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import {
  claimLocalCampaignSync,
  recordLocalCampaignSyncAudit,
  updateLocalCampaign,
  type LocalCampaign,
} from "@/lib/campaigns/storage";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn, soqlLiteral } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

type CompositeSaveResult = {
  id?: string;
  success?: boolean;
  errors?: Array<{ message?: string; statusCode?: string; fields?: string[] }>;
};

type RouteContext = { params: Promise<{ campaignId: string }> };

function errorText(result?: CompositeSaveResult) {
  return (result?.errors ?? [])
    .map((error) => [error.statusCode, error.message].filter(Boolean).join(": "))
    .filter(Boolean)
    .join("; ") || "Salesforce did not confirm Campaign Member creation.";
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaigns-sync");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const { campaignId } = await context.params;
  let claimedCampaign: LocalCampaign | null = null;

  try {
    const claim = await claimLocalCampaignSync(
      campaignId,
      auth.user.salesforceOrgId,
      auth.access.visibility,
    );
    if (!claim.campaign && claim.conflict) {
      return NextResponse.json({
        error: "This campaign is already syncing. Wait for the current sync to finish before retrying.",
      }, { status: 409 });
    }
    if (!claim.campaign) {
      return NextResponse.json({ error: "Campaign was not found in local storage." }, { status: 404 });
    }
    claimedCampaign = claim.campaign;

    const campaign = claimedCampaign;
    if (!campaign.contacts.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        salesforceSyncStatus: "FAILED",
        salesforceSyncError: "This campaign has no saved Contacts.",
        syncStartedAt: null,
      }));
      return NextResponse.json({ error: "This campaign has no saved Contacts." }, { status: 400 });
    }
    if (campaign.contacts.length > MAX_CAMPAIGN_CONTACTS) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        salesforceSyncStatus: "FAILED",
        salesforceSyncError: "A Salesforce campaign batch cannot exceed " + MAX_CAMPAIGN_CONTACTS + " Contacts.",
        syncStartedAt: null,
      }));
      return NextResponse.json({ error: "A Salesforce campaign batch cannot exceed " + MAX_CAMPAIGN_CONTACTS + " Contacts." }, { status: 400 });
    }

    const client = await SalesforceClient.forUser(auth.user.id);
    // Keep the Salesforce Campaign Name exactly as entered. A persisted create
    // attempt timestamp lets a retry recover a Campaign if Salesforce completed
    // creation but the HTTP response was lost, without adding an internal prefix.
    let salesforceCampaignId = campaign.salesforceCampaignId;
    if (!salesforceCampaignId) {
      const createAttemptAt = campaign.salesforceCreateAttemptedAt ?? new Date().toISOString();
      if (!campaign.salesforceCreateAttemptedAt) {
        const marked = await updateLocalCampaign(campaign.id, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
          ...current,
          salesforceCreateAttemptedAt: createAttemptAt,
        }));
        if (!marked) throw new Error("Could not record the Salesforce Campaign creation attempt locally.");
      }

      const fromTime = new Date(Date.parse(createAttemptAt) - 2 * 60 * 1000).toISOString();
      const throughTime = new Date(Date.parse(createAttemptAt) + 10 * 60 * 1000).toISOString();
      // Never trust a Campaign Owner supplied by an old local draft. The
      // connected Salesforce user is the only permitted Campaign Owner.
      const campaignFieldValues = Object.fromEntries(
        Object.entries(campaign.salesforceFields ?? {}).filter(([field]) => field !== "OwnerId"),
      );
      const campaignOwnerId = auth.user.salesforceUserId;
      const existingCampaign = await client.query<SfRecord>(
        "SELECT Id FROM Campaign WHERE Name = " + soqlLiteral(campaign.name)
          + " AND OwnerId = " + soqlLiteral(campaignOwnerId)
          + " AND CreatedDate >= " + fromTime
          + " AND CreatedDate <= " + throughTime
          + " ORDER BY CreatedDate DESC LIMIT 2",
      );
      if (existingCampaign.records.length > 1) {
        throw new Error("More than one recently created Salesforce Campaign has this exact name and owner. Resolve the duplicate in Salesforce before retrying.");
      }
      salesforceCampaignId = typeof existingCampaign.records[0]?.Id === "string"
        ? String(existingCampaign.records[0].Id)
        : null;

      if (!salesforceCampaignId) {
        const describe = await client.describeObject("Campaign");
        const values: Record<string, unknown> = {
          Name: campaign.name,
          ...campaignFieldValues,
        };
        if (describe.fields.some((field) => field.name === "OwnerId" && field.createable)) {
          values.OwnerId = auth.user.salesforceUserId;
        }
        const created = await client.createRecord<{ id: string; success: boolean; errors?: unknown[] }>(
          "Campaign",
          values,
        );
        if (!created.success || !created.id) {
          throw new Error("Salesforce did not return a Campaign ID after creation.");
        }
        salesforceCampaignId = created.id;
      }

      const saved = await updateLocalCampaign(campaign.id, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        salesforceCampaignId,
      }));
      if (!saved) throw new Error("Campaign disappeared from local storage after Salesforce Campaign creation.");
    }

    const contactIds = campaign.contacts.map((contact) => contact.salesforceContactId);
    const existingMembers = await client.queryAllPages<SfRecord>(
      "SELECT Id, ContactId FROM CampaignMember WHERE CampaignId = " + soqlLiteral(salesforceCampaignId)
        + " AND ContactId IN " + soqlIn(contactIds),
      MAX_CAMPAIGN_CONTACTS,
    );
    const memberByContact = new Map<string, string>();
    for (const member of existingMembers) {
      if (typeof member.ContactId === "string" && typeof member.Id === "string") {
        memberByContact.set(member.ContactId, member.Id);
      }
    }

    const missingContactIds = contactIds.filter((id) => !memberByContact.has(id));
    const creationErrors = new Map<string, string>();
    for (let index = 0; index < missingContactIds.length; index += MAX_CAMPAIGN_CONTACTS) {
      const batch = missingContactIds.slice(index, index + MAX_CAMPAIGN_CONTACTS);
      const results = await client.createRecords<CompositeSaveResult>(
        "CampaignMember",
        batch.map((contactId) => ({
          CampaignId: salesforceCampaignId,
          ContactId: contactId,
        })),
      );
      results.forEach((result, resultIndex) => {
        if (result.success && result.id) return;
        creationErrors.set(batch[resultIndex], errorText(result));
      });
    }

    // Re-read Salesforce after writes; existing members are retained and are
    // not inserted again on retries.
    const verifiedMembers = await client.queryAllPages<SfRecord>(
      "SELECT Id, ContactId FROM CampaignMember WHERE CampaignId = " + soqlLiteral(salesforceCampaignId)
        + " AND ContactId IN " + soqlIn(contactIds),
      MAX_CAMPAIGN_CONTACTS,
    );
    memberByContact.clear();
    for (const member of verifiedMembers) {
      if (typeof member.ContactId === "string" && typeof member.Id === "string") {
        memberByContact.set(member.ContactId, member.Id);
      }
    }

    const successfulIds = new Set(memberByContact.keys());
    const failedIds = contactIds.filter((id) => !successfulIds.has(id));
    const syncStatus: LocalCampaign["salesforceSyncStatus"] = failedIds.length === 0
      ? "COMPLETED"
      : successfulIds.size > 0
        ? "PARTIAL"
        : "FAILED";
    const syncError = failedIds.length
      ? failedIds.length + " Campaign Member(s) could not be verified in Salesforce."
      : null;
    const syncedAt = failedIds.length === 0 ? new Date().toISOString() : null;

    const updatedCampaign = await updateLocalCampaign(campaign.id, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
      ...current,
      salesforceCampaignId,
      salesforceSyncStatus: syncStatus,
      salesforceSyncError: syncError,
      salesforceSyncedAt: syncedAt,
      syncStartedAt: null,
      status: syncStatus === "COMPLETED" ? "READY" : "DRAFT",
      contacts: current.contacts.map((contact) => {
        const memberId = memberByContact.get(contact.salesforceContactId);
        return memberId
          ? {
              ...contact,
              salesforceCampaignMemberId: memberId,
              status: "SYNCED_TO_SALESFORCE",
              failureReason: null,
            }
          : {
              ...contact,
              status: "FAILED",
              failureReason: creationErrors.get(contact.salesforceContactId) ?? "Salesforce Campaign Member was not returned after sync.",
            };
      }),
    }));
    if (!updatedCampaign) throw new Error("Campaign disappeared from local storage after Salesforce sync.");

    await recordLocalCampaignSyncAudit(updatedCampaign, {
      salesforceCampaignId,
      requestedContacts: contactIds.length,
      syncedContacts: successfulIds.size,
      failedContacts: failedIds.length,
    });

    return NextResponse.json({
      campaignId: campaign.id,
      salesforceCampaignId,
      syncStatus,
      selectedCount: contactIds.length,
      syncedCount: successfulIds.size,
      failedCount: failedIds.length,
      alreadyPresentCount: existingMembers.length,
      failed: failedIds.map((id) => ({
        contactId: id,
        reason: creationErrors.get(id) ?? "Salesforce Campaign Member could not be verified.",
      })),
      message: failedIds.length
        ? "Synced " + successfulIds.size + " of " + contactIds.length + " Contacts. You can safely retry the failed members."
        : "All " + successfulIds.size + " Contacts are synced to Salesforce.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Salesforce Campaign sync failed.";
    log("error", "Campaign Salesforce sync failed", {
      salesforceUserId: auth.user.salesforceUserId,
      campaignId,
      error: message,
    });
    try {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        salesforceSyncStatus: "FAILED",
        salesforceSyncError: message.slice(0, 1000),
        syncStartedAt: null,
      }));
    } catch {
      // Preserve the original Salesforce error if local storage also fails.
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
