import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, deleteLocalCampaign, type LocalCampaignContact } from "@/lib/campaigns/storage";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlLiteral } from "@/lib/salesforce/field-map";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-details");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const { campaignId } = await context.params;
  try {
    const campaign = await getLocalCampaign(
      campaignId,
      auth.user.salesforceOrgId,
      auth.access.visibility,
    );
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });

    const contacts = campaign.contacts.map((contact) => ({
      id: contact.salesforceContactId,
      accountId: contact.salesforceAccountId,
      campaignMemberId: contact.salesforceCampaignMemberId,
      name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
      email: contact.email,
      phone: contact.phone,
      mobilePhone: contact.mobilePhone,
      accountName: contact.accountName,
      industry: contact.accountIndustry,
      syncStatus: contact.status,
      failureReason: contact.failureReason,
      emailStatus: contact.emailSendStatus,
      emailSentAt: contact.emailSentAt,
      emailError: contact.emailSendError,
      callStatus: contact.callStatus,
      callAttemptedAt: contact.callAttemptedAt,
      callResult: contact.callResult,
    }));
    const count = (predicate: (contact: LocalCampaignContact) => boolean) =>
      campaign.contacts.filter(predicate).length;

    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel ?? "EMAIL",
        status: campaign.status,
        team: campaign.team,
        campaignType: campaign.campaignType,
        description: String(campaign.salesforceFields?.Description ?? ""),
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        lookbackDays: campaign.lookbackDays,
        filters: campaign.filters,
        regions: campaign.regions,
        industries: campaign.industries,
        countries: campaign.countries,
        states: campaign.states,
        timeZones: campaign.timeZones,
        hqRegions: campaign.hqRegions,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        salesforceSyncError: campaign.salesforceSyncError,
        salesforceSyncedAt: campaign.salesforceSyncedAt,
        emailSendStatus: campaign.emailSendStatus ?? "NOT_STARTED",
        emailSendStartedAt: campaign.emailSendStartedAt,
        contactCount: contacts.length,
        emailAcceptedCount: count((contact) => contact.emailSendStatus === "ACCEPTED"),
        emailFailedCount: count((contact) => contact.emailSendStatus === "FAILED"),
        emailSkippedCount: count((contact) => contact.emailSendStatus === "SKIPPED"),
        emailUnknownCount: count((contact) => contact.emailSendStatus === "UNKNOWN" || contact.emailSendStatus === "SENDING"),
        emailReadyCount: count((contact) => contact.emailSendStatus === "NOT_SENT" || contact.emailSendStatus === "FAILED"),
        callReadyCount: count((contact) => contact.callStatus === "NOT_STARTED" || contact.callStatus === "FAILED"),
        callCompletedCount: count((contact) => contact.callStatus === "COMPLETED"),
        callFailedCount: count((contact) => contact.callStatus === "FAILED"),
        callSkippedCount: count((contact) => contact.callStatus === "SKIPPED"),
        contacts,
        callEvents: campaign.orumCallEvents ?? [],
      },
      audit: [],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign details could not be loaded.",
    }, { status: 500 });
  }
}


export async function DELETE(_request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-delete");
  if (auth.response || !auth.user || !auth.access) {
    return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  if (auth.access.level !== "ADMIN" || !auth.access.visibility.allOrg) {
    return NextResponse.json({ error: "Only Campaign Manager system administrators can delete campaigns." }, { status: 403 });
  }

  const { campaignId } = await context.params;
  try {
    const local = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    const client = await SalesforceClient.forUser(auth.user.id);
    const describe = await client.describeObject("Campaign");

    if (local?.salesforceCampaignId) {
      if (!describe.deletable) {
        return NextResponse.json({
          error: "Salesforce does not grant this user Delete access to Campaign. Ask your Salesforce administrator for Campaign Delete permission and Marketing User access.",
        }, { status: 403 });
      }
      // Delete Salesforce first. Keep the local copy if Salesforce rejects the delete.
      await client.deleteRecord("Campaign", local.salesforceCampaignId);
      const deleted = await deleteLocalCampaign(
        local.id,
        auth.user.salesforceOrgId,
        auth.access.visibility,
        auth.user.salesforceUserId,
      );
      if (!deleted) {
        return NextResponse.json({
          error: "The Salesforce Campaign was deleted, but its local Campaign Manager copy could not be removed. Refresh and retry local cleanup.",
          salesforceDeleted: true,
        }, { status: 502 });
      }
      return NextResponse.json({
        deleted: true,
        salesforceDeleted: true,
        campaignName: deleted.name,
        message: "Campaign deleted from Salesforce and Campaign Manager.",
      });
    }

    if (local) {
      const deleted = await deleteLocalCampaign(
        local.id,
        auth.user.salesforceOrgId,
        auth.access.visibility,
        auth.user.salesforceUserId,
      );
      if (!deleted) return NextResponse.json({ error: "Campaign could not be removed from local storage." }, { status: 500 });
      return NextResponse.json({
        deleted: true,
        salesforceDeleted: false,
        campaignName: deleted.name,
        message: "Unsynced campaign deleted from Campaign Manager. No Salesforce Campaign record was linked to it.",
      });
    }

    if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(campaignId)) {
      return NextResponse.json({ error: "Campaign was not found in Campaign Manager or Salesforce." }, { status: 404 });
    }
    if (!describe.deletable) {
      return NextResponse.json({
        error: "Salesforce does not grant this user Delete access to Campaign. Ask your Salesforce administrator for Campaign Delete permission and Marketing User access.",
      }, { status: 403 });
    }
    const visible = await client.query<SfRecord>(
      "SELECT Id, Name FROM Campaign WHERE Id = " + soqlLiteral(campaignId) + " LIMIT 1",
    );
    if (!visible.records.length) {
      return NextResponse.json({ error: "Salesforce Campaign was not found or is not visible to this administrator." }, { status: 404 });
    }
    await client.deleteRecord("Campaign", campaignId);
    return NextResponse.json({
      deleted: true,
      salesforceDeleted: true,
      campaignName: typeof visible.records[0].Name === "string" ? visible.records[0].Name : null,
      message: "Salesforce Campaign deleted.",
    });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign could not be deleted.",
      salesforceDeleted: false,
    }, { status: 502 });
  }
}
