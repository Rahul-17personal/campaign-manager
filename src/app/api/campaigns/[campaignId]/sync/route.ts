import { NextRequest, NextResponse } from "next/server";
import { CampaignSyncStatus, CampaignStatus, ContactCampaignStatus } from "@prisma/client";
import { apiUser } from "@/lib/auth/api-user";
import { ensureCampaignDatabaseUser } from "@/lib/campaigns/storage";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/validate-email-selection";
import { prisma } from "@/lib/prisma";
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

export async function POST(_request: NextRequest, context: RouteContext) {
  const auth = await apiUser(_request, "campaigns-sync");
  if (auth.response || !auth.user) return auth.response;

  const { campaignId } = await context.params;
  try {
    const userId = await ensureCampaignDatabaseUser(auth.user);
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, userId },
      include: { contacts: { orderBy: { createdAt: "asc" } } },
    });
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if (!campaign.contacts.length) return NextResponse.json({ error: "This campaign has no saved Contacts." }, { status: 400 });
    if (campaign.contacts.length > MAX_CAMPAIGN_CONTACTS) {
      return NextResponse.json({ error: \`A Salesforce campaign batch cannot exceed \${MAX_CAMPAIGN_CONTACTS} Contacts.\` }, { status: 400 });
    }

    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    const claim = await prisma.campaign.updateMany({
      where: {
        id: campaign.id,
        userId,
        OR: [
          { salesforceSyncStatus: { not: CampaignSyncStatus.IN_PROGRESS } },
          { syncStartedAt: null },
          { syncStartedAt: { lt: staleBefore } },
        ],
      },
      data: {
        salesforceSyncStatus: CampaignSyncStatus.IN_PROGRESS,
        salesforceSyncError: null,
        syncStartedAt: new Date(),
      },
    });
    if (claim.count !== 1) {
      return NextResponse.json({
        error: "This campaign is already syncing. Wait for the current sync to finish before retrying.",
      }, { status: 409 });
    }

    const client = await SalesforceClient.forUser(auth.user.id);
    const uniqueSalesforceName = \`CM-\${campaign.id}-\${campaign.name}\`.slice(0, 80);

    // The deterministic Campaign name makes a retry safe if Salesforce created
    // the Campaign but the app process stopped before saving its returned ID.
    let salesforceCampaignId = campaign.salesforceCampaignId;
    if (!salesforceCampaignId) {
      const existingCampaign = await client.query<SfRecord>(
        \`SELECT Id FROM Campaign
         WHERE Name = \${soqlLiteral(uniqueSalesforceName)}
           AND OwnerId = \${soqlLiteral(auth.user.salesforceUserId)}
         LIMIT 1\`,
      );
      salesforceCampaignId = existingCampaign.records[0]?.Id ?? null;

      if (!salesforceCampaignId) {
        const created = await client.createRecord<{ id: string; success: boolean; errors?: unknown[] }>(
          "Campaign",
          {
            Name: uniqueSalesforceName,
            IsActive: true,
            OwnerId: auth.user.salesforceUserId,
          },
        );
        if (!created.success || !created.id) {
          throw new Error("Salesforce did not return a Campaign ID after creation.");
        }
        salesforceCampaignId = created.id;
      }

      await prisma.campaign.update({
        where: { id: campaign.id },
        data: { salesforceCampaignId },
      });
    }

    const contactIds = campaign.contacts.map((contact) => contact.salesforceContactId);
    const existingMembers = await client.queryAllPages<SfRecord>(
      \`SELECT Id, ContactId FROM CampaignMember
       WHERE CampaignId = \${soqlLiteral(salesforceCampaignId)}
         AND ContactId IN \${soqlIn(contactIds)}\`,
      MAX_CAMPAIGN_CONTACTS,
    );
    const memberByContact = new Map<string, string>();
    for (const member of existingMembers) {
      if (typeof member.ContactId === "string") memberByContact.set(member.ContactId, member.Id);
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
          // Let Salesforce apply the Campaign's configured default member status.
        })),
      );
      results.forEach((result, resultIndex) => {
        if (result.success && result.id) return;
        creationErrors.set(batch[resultIndex], errorText(result));
      });
    }

    // Re-read Salesforce after inserts. This confirms successes and makes
    // duplicate-value responses harmless on retries or concurrent external syncs.
    const verifiedMembers = await client.queryAllPages<SfRecord>(
      \`SELECT Id, ContactId FROM CampaignMember
       WHERE CampaignId = \${soqlLiteral(salesforceCampaignId)}
         AND ContactId IN \${soqlIn(contactIds)}\`,
      MAX_CAMPAIGN_CONTACTS,
    );
    memberByContact.clear();
    for (const member of verifiedMembers) {
      if (typeof member.ContactId === "string") memberByContact.set(member.ContactId, member.Id);
    }

    const successfulIds = new Set(memberByContact.keys());
    const failedIds = contactIds.filter((id) => !successfulIds.has(id));
    await prisma.$transaction(
      campaign.contacts.map((contact) => {
        const memberId = memberByContact.get(contact.salesforceContactId);
        return prisma.campaignContact.updateMany({
          where: { campaignId: campaign.id, salesforceContactId: contact.salesforceContactId },
          data: memberId
            ? {
                salesforceCampaignMemberId: memberId,
                status: ContactCampaignStatus.SYNCED_TO_SALESFORCE,
                failureReason: null,
              }
            : {
                status: ContactCampaignStatus.FAILED,
                failureReason: creationErrors.get(contact.salesforceContactId) ?? "Salesforce Campaign Member was not returned after sync.",
              },
        });
      }),
    );

    const syncStatus = failedIds.length === 0
      ? CampaignSyncStatus.COMPLETED
      : successfulIds.size > 0
        ? CampaignSyncStatus.PARTIAL
        : CampaignSyncStatus.FAILED;
    const syncError = failedIds.length
      ? \`\${failedIds.length} Campaign Member(s) could not be verified in Salesforce.\`
      : null;
    await prisma.$transaction([
      prisma.campaign.update({
        where: { id: campaign.id },
        data: {
          salesforceCampaignId,
          salesforceSyncStatus: syncStatus,
          salesforceSyncError: syncError,
          salesforceSyncedAt: failedIds.length ? null : new Date(),
          syncStartedAt: null,
          status: syncStatus === CampaignSyncStatus.COMPLETED ? CampaignStatus.READY : CampaignStatus.DRAFT,
        },
      }),
      prisma.auditLog.create({
        data: {
          userId,
          campaignId: campaign.id,
          action: "CAMPAIGN_SALESFORCE_SYNC",
          entityType: "Campaign",
          entityId: campaign.id,
          metadata: {
            salesforceCampaignId,
            requestedContacts: contactIds.length,
            syncedContacts: successfulIds.size,
            failedContacts: failedIds.length,
          },
        },
      }),
    ]);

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
        ? \`Synced \${successfulIds.size} of \${contactIds.length} Contacts. You can safely retry the failed members.\`
        : \`All \${successfulIds.size} Contacts are synced to Salesforce.\`,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Salesforce Campaign sync failed.";
    log("error", "Campaign Salesforce sync failed", {
      salesforceUserId: auth.user.salesforceUserId,
      campaignId,
      error: message,
    });
    try {
      const userId = await ensureCampaignDatabaseUser(auth.user);
      await prisma.campaign.updateMany({
        where: { id: campaignId, userId },
        data: {
          salesforceSyncStatus: CampaignSyncStatus.FAILED,
          salesforceSyncError: message.slice(0, 1000),
          syncStartedAt: null,
        },
      });
    } catch {
      // Preserve the original Salesforce error if the database is also unavailable.
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
