import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, type LocalCampaignContact } from "@/lib/campaigns/storage";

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
