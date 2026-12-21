import { NextRequest, NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { listLocalCampaigns } from "@/lib/campaigns/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedRanges = ["7d", "30d", "90d", "all"] as const;
type ReportRange = (typeof allowedRanges)[number];

function count<T>(items: T[], predicate: (item: T) => boolean) {
  return items.filter(predicate).length;
}

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "manager-reports");
  if (auth.response || !auth.user) return auth.response;

  const requestedRange = request.nextUrl.searchParams.get("range") ?? "30d";
  if (!allowedRanges.includes(requestedRange as ReportRange)) {
    return NextResponse.json({ error: "Range must be 7d, 30d, 90d or all." }, { status: 400 });
  }
  const range = requestedRange as ReportRange;
  const generatedAt = new Date();
  const cutoff = range === "all"
    ? null
    : new Date(generatedAt.getTime() - Number(range.slice(0, -1)) * 24 * 60 * 60 * 1000);

  try {
    const stored = await listLocalCampaigns(auth.user.salesforceOrgId, auth.user.salesforceUserId);
    const selected = stored.filter((campaign) => !cutoff || Date.parse(campaign.createdAt) >= cutoff.getTime());

    const campaigns = selected.map((campaign) => {
      const isEmail = (campaign.channel ?? "EMAIL") === "EMAIL";
      const contacts = campaign.contacts;
      const cadence = campaign.emailCadence ?? null;
      return {
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel ?? "EMAIL",
        team: campaign.team || "Unassigned",
        campaignType: campaign.campaignType,
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        contactCount: contacts.length,
        email: {
          accepted: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "ACCEPTED") : 0,
          failed: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "FAILED") : 0,
          skipped: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "SKIPPED") : 0,
          uncertain: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "UNKNOWN") : 0,
          sending: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "SENDING") : 0,
          notSent: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "NOT_SENT") : 0,
        },
        calling: {
          completed: !isEmail ? count(contacts, (contact) => contact.callStatus === "COMPLETED") : 0,
          failed: !isEmail ? count(contacts, (contact) => contact.callStatus === "FAILED") : 0,
          skipped: !isEmail ? count(contacts, (contact) => contact.callStatus === "SKIPPED") : 0,
          queued: !isEmail ? count(contacts, (contact) => contact.callStatus === "QUEUED") : 0,
          inProgress: !isEmail ? count(contacts, (contact) => contact.callStatus === "IN_PROGRESS") : 0,
          notStarted: !isEmail ? count(contacts, (contact) => contact.callStatus === "NOT_STARTED") : 0,
        },
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        cadence: cadence ? {
          status: cadence.status,
          frequency: cadence.frequency,
          interval: cadence.interval,
          runCount: cadence.runCount,
          maxRuns: cadence.maxRuns,
          nextRunAt: cadence.nextRunAt,
          lastRunAt: cadence.lastRunAt,
          lastRunSummary: cadence.lastRunSummary,
          lastRunError: cadence.lastRunError,
        } : null,
      };
    });

    const emailCampaigns = campaigns.filter((campaign) => campaign.channel === "EMAIL");
    const callingCampaigns = campaigns.filter((campaign) => campaign.channel === "CALL");
    const email = {
      accepted: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.accepted, 0),
      failed: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.failed, 0),
      skipped: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.skipped, 0),
      uncertain: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.uncertain, 0),
      sending: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.sending, 0),
      notSent: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.notSent, 0),
    };
    const calling = {
      completed: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.completed, 0),
      failed: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.failed, 0),
      skipped: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.skipped, 0),
      queued: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.queued, 0),
      inProgress: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.inProgress, 0),
      notStarted: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.notStarted, 0),
    };

    const teamMap = new Map<string, { team: string; campaigns: number; contacts: number; emailCampaigns: number; callingCampaigns: number }>();
    for (const campaign of campaigns) {
      const current = teamMap.get(campaign.team) ?? {
        team: campaign.team,
        campaigns: 0,
        contacts: 0,
        emailCampaigns: 0,
        callingCampaigns: 0,
      };
      current.campaigns += 1;
      current.contacts += campaign.contactCount;
      if (campaign.channel === "EMAIL") current.emailCampaigns += 1;
      else current.callingCampaigns += 1;
      teamMap.set(campaign.team, current);
    }

    return NextResponse.json({
      generatedAt: generatedAt.toISOString(),
      range,
      scope: {
        salesforceUserId: auth.user.salesforceUserId,
        salesforceOrgId: auth.user.salesforceOrgId,
        ownerScoped: true,
      },
      summary: {
        campaignCount: campaigns.length,
        emailCampaignCount: emailCampaigns.length,
        callingCampaignCount: callingCampaigns.length,
        totalContacts: campaigns.reduce((sum, campaign) => sum + campaign.contactCount, 0),
        salesforceSyncedCampaigns: count(campaigns, (campaign) => campaign.salesforceSyncStatus === "COMPLETED"),
        salesforcePendingCampaigns: count(campaigns, (campaign) => campaign.salesforceSyncStatus === "PENDING" || campaign.salesforceSyncStatus === "IN_PROGRESS"),
        salesforcePartialCampaigns: count(campaigns, (campaign) => campaign.salesforceSyncStatus === "PARTIAL"),
        salesforceFailedCampaigns: count(campaigns, (campaign) => campaign.salesforceSyncStatus === "FAILED"),
        activeCadences: count(campaigns, (campaign) => campaign.cadence?.status === "ACTIVE" || campaign.cadence?.status === "RUNNING"),
        pausedCadences: count(campaigns, (campaign) => campaign.cadence?.status === "PAUSED"),
        completedCadences: count(campaigns, (campaign) => campaign.cadence?.status === "COMPLETED"),
      },
      email,
      calling,
      teams: [...teamMap.values()].sort((a, b) => b.contacts - a.contacts),
      campaigns,
      dataNotes: [
        "Campaigns are filtered by campaign creation date for the selected period.",
        "Contact totals count campaign memberships; the same Contact can appear in more than one campaign.",
        "Email accepted/failed/skipped figures are the current saved recipient statuses, not a historical count of every send attempt.",
        "Accepted means the Power Automate/Outlook connector accepted the send action; it does not confirm inbox delivery.",
        "Reports are scoped to the signed-in Salesforce user and org. They do not yet aggregate campaigns owned by other users.",
      ],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Manager reports could not be generated.",
    }, { status: 500 });
  }
}
