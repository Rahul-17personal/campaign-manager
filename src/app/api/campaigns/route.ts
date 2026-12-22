import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser, apiCampaignUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { validateCallCampaignSelection } from "@/lib/campaigns/validate-call-selection";
import { buildSalesforceCampaignFields, campaignDetailsSchema } from "@/lib/campaigns/campaign-fields";
import { createLocalCampaign, listLocalCampaigns } from "@/lib/campaigns/storage";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  channel: z.enum(["EMAIL", "CALL"]).default("EMAIL"),
  contactIds: z.array(z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/)).min(1).max(MAX_CAMPAIGN_CONTACTS),
  lookbackDays: z.number().int().min(1).max(730).default(90),
  filters: z.unknown().optional(),
  campaignDetails: z.unknown(),
}).superRefine((value, context) => {
  if (new Set(value.contactIds).size !== value.contactIds.length) {
    context.addIssue({ code: "custom", message: "Duplicate Contact IDs are not allowed.", path: ["contactIds"] });
  }
});

export async function GET(request: NextRequest) {
  const auth = await apiCampaignUser(request, "campaigns-list");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });

  // Start the local cadence worker from this Node.js-only API route.
  // Keeping the Node-only dependencies out of the global instrumentation entry
  // avoids bundling node:crypto / fs into Edge or browser compilation.
  const { startCampaignCadenceRunner } = await import("@/lib/campaigns/cadence-runner");
  startCampaignCadenceRunner();

  try {
    const requestedChannel = request.nextUrl.searchParams.get("channel");
    if (requestedChannel && requestedChannel !== "EMAIL" && requestedChannel !== "CALL") {
      return NextResponse.json({ error: "Channel must be EMAIL or CALL." }, { status: 400 });
    }
    const storedCampaigns = await listLocalCampaigns(auth.user.salesforceOrgId, auth.access.visibility);
    const campaigns = requestedChannel
      ? storedCampaigns.filter((campaign) => (campaign.channel ?? "EMAIL") === requestedChannel)
      : storedCampaigns;

    const ownerIds = [...new Set(campaigns.map((campaign) => campaign.ownerSalesforceUserId))];
    const owners = new Map<string, { name: string; roleName: string | null }>();
    if (auth.user.salesforceUsername) {
      owners.set(auth.user.salesforceUserId, { name: auth.user.salesforceUsername, roleName: auth.access.roleName });
    }
    if (ownerIds.length) {
      try {
        const salesforce = await SalesforceClient.forUser(auth.user.id);
        const records = await salesforce.queryAllPages<SfRecord>(
          "SELECT Id, Name, UserRole.Name FROM User WHERE Id IN " + soqlIn(ownerIds),
          ownerIds.length,
        );
        for (const record of records) {
          const id = typeof record.Id === "string" ? record.Id : null;
          const name = typeof record.Name === "string" ? record.Name : null;
          const relatedRole = record.UserRole && typeof record.UserRole === "object" ? record.UserRole as SfRecord : null;
          const roleName = relatedRole && typeof relatedRole.Name === "string" ? relatedRole.Name : null;
          if (id && name) owners.set(id, { name, roleName });
        }
      } catch (error) {
        log("warn", "Campaign owner names could not be resolved for campaign library", {
          error: error instanceof Error ? error.message : "Salesforce User lookup failed.",
        });
      }
    }

    return NextResponse.json({
      access: {
        level: auth.access.level,
        label: auth.access.label,
        roleName: auth.access.roleName,
        warning: auth.access.warning ?? null,
      },
      campaigns: campaigns.map((campaign) => ({
        createdBy: owners.get(campaign.ownerSalesforceUserId)?.name
          ?? (campaign.ownerSalesforceUserId === auth.user.salesforceUserId ? auth.user.salesforceUsername ?? "Current user" : "Salesforce user"),
        ownerRoleName: owners.get(campaign.ownerSalesforceUserId)?.roleName ?? campaign.team ?? "Unassigned",
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel ?? "EMAIL",
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        salesforceSyncError: campaign.salesforceSyncError,
        contactCount: campaign.contacts.length,
        associatedAccountCount: new Set(campaign.contacts.map((contact) => contact.salesforceAccountId).filter((id): id is string => Boolean(id))).size,
        salesforceAccountSyncStatus: campaign.salesforceAccountSyncStatus ?? "NOT_CHECKED",
        salesforceAccountSyncError: campaign.salesforceAccountSyncError ?? null,
        salesforceAccountMemberCount: campaign.salesforceAccountMemberCount ?? 0,
        emailAcceptedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "ACCEPTED").length,
        emailFailedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "FAILED").length,
        emailSkippedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "SKIPPED").length,
        emailUnknownCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "UNKNOWN" || contact.emailSendStatus === "SENDING").length,
        emailRemainingCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "NOT_SENT" || contact.emailSendStatus === "FAILED").length,
        emailSendStatus: campaign.emailSendStatus ?? "NOT_STARTED",
        callReadyCount: campaign.contacts.filter((contact) => (contact.callStatus ?? "NOT_STARTED") === "NOT_STARTED" || contact.callStatus === "FAILED").length,
        callCompletedCount: campaign.contacts.filter((contact) => contact.callStatus === "COMPLETED").length,
        callFailedCount: campaign.contacts.filter((contact) => contact.callStatus === "FAILED").length,
        callSkippedCount: campaign.contacts.filter((contact) => contact.callStatus === "SKIPPED").length,
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        salesforceSyncedAt: campaign.salesforceSyncedAt,
        emailCadence: campaign.emailCadence ? {
          status: campaign.emailCadence.status,
          frequency: campaign.emailCadence.frequency,
          interval: campaign.emailCadence.interval,
          daysOfWeek: campaign.emailCadence.daysOfWeek,
          sendTime: campaign.emailCadence.sendTime,
          timeZone: campaign.emailCadence.timeZone,
          runCount: campaign.emailCadence.runCount,
          maxRuns: campaign.emailCadence.maxRuns,
          nextRunAt: campaign.emailCadence.nextRunAt,
          lastRunAt: campaign.emailCadence.lastRunAt,
          lastRunStatus: campaign.emailCadence.lastRunStatus,
          lastRunSummary: campaign.emailCadence.lastRunSummary,
          lastRunError: campaign.emailCadence.lastRunError,
        } : null,
      })),
      storage: "local-file",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Local campaigns could not be loaded.";
    log("error", "Local campaign list failed", { error: message });
    return NextResponse.json({ error: "Local campaign storage could not be read. Check that the project folder is writable. " + message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await apiUser(request, "campaigns-create");
  if (auth.response || !auth.user) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "A valid JSON request body is required." }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid campaign details.", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { name, channel, contactIds, lookbackDays } = parsed.data;
    const campaignDetailsResult = campaignDetailsSchema.safeParse(parsed.data.campaignDetails);
    if (!campaignDetailsResult.success) {
      return NextResponse.json({ error: "Campaign details are invalid.", issues: campaignDetailsResult.error.issues }, { status: 400 });
    }
    const filtersResult = campaignFilterSchema.safeParse(parsed.data.filters ?? { lookbackDays });
    if (!filtersResult.success) {
      return NextResponse.json({ error: "Campaign filters are invalid.", issues: filtersResult.error.issues }, { status: 400 });
    }
    const filters = { ...filtersResult.data, lookbackDays };

    const client = await SalesforceClient.forUser(auth.user.id);
    const salesforceFields = await buildSalesforceCampaignFields(client, campaignDetailsResult.data);
    const validation = channel === "CALL"
      ? await validateCallCampaignSelection(client, contactIds, lookbackDays)
      : await validateEmailCampaignSelection(client, contactIds, lookbackDays);
    if (validation.excluded.length || validation.eligibleContacts.length !== contactIds.length) {
      return NextResponse.json({
        error: channel === "CALL"
          ? "Calling campaign was not saved because one or more selected Contacts no longer have a verified mobile number and callable status. Remove excluded Contacts and run calling eligibility again."
          : "Campaign was not saved because one or more selected Contacts are no longer email-eligible. Remove the excluded Contacts and run the check again.",
        eligibleCount: validation.eligibleContacts.length,
        excluded: validation.excluded,
      }, { status: 409 });
    }

    const campaign = await createLocalCampaign({
      channel,
      ownerSalesforceOrgId: auth.user.salesforceOrgId,
      ownerSalesforceUserId: auth.user.salesforceUserId,
      name,
      team: filters.team || null,
      campaignType: filters.campaignType || null,
      regions: filters.regions,
      industries: filters.industries,
      countries: filters.countries.length ? filters.countries : filters.regions,
      states: filters.states,
      timeZones: filters.timeZones,
      hqRegions: filters.hqRegions,
      salesforceFields,
      filters: {
        team: filters.team,
        campaignType: filters.campaignType,
        countries: filters.countries.length ? filters.countries : filters.regions,
        states: filters.states,
        timeZones: filters.timeZones,
        hqRegions: filters.hqRegions,
        industries: filters.industries,
        lookbackDays,
      },
      lookbackDays,
      status: "DRAFT",
      salesforceSyncStatus: "PENDING",
      salesforceCampaignId: null,
      salesforceCreateAttemptedAt: null,
      salesforceSyncError: null,
      salesforceSyncedAt: null,
      syncStartedAt: null,
      emailSendStatus: "NOT_STARTED",
      emailSendStartedAt: null,
      contacts: validation.eligibleContacts.map((contact) => ({
        salesforceContactId: contact.salesforceContactId,
        salesforceAccountId: contact.salesforceAccountId,
        salesforceCampaignMemberId: null,
        accountName: contact.accountName,
        accountIndustry: contact.accountIndustry,
        email: contact.email,
        phone: contact.phone,
        mobilePhone: contact.mobilePhone,
        firstName: contact.firstName,
        lastName: contact.lastName,
        status: "SELECTED" as const,
        channel,
        emailEngaged: contact.emailEngaged,
        lastEmailActivityAt: contact.lastEmailActivityAt ? contact.lastEmailActivityAt.toISOString() : null,
        callEngaged: contact.callEngaged,
        lastCallActivityAt: contact.lastCallActivityAt ? contact.lastCallActivityAt.toISOString() : null,
        taskEngaged: contact.taskEngaged,
        lastTaskActivityAt: contact.lastTaskActivityAt ? contact.lastTaskActivityAt.toISOString() : null,
        failureReason: null,
        emailSendStatus: "NOT_SENT",
        emailSentAt: null,
        emailSendError: null,
        callStatus: "NOT_STARTED",
        callAttemptedAt: null,
        callResult: null,
      })),
    });

    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel,
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        contactCount: campaign.contacts.length,
        createdAt: campaign.createdAt,
      },
      message: "Saved " + (channel === "CALL" ? "calling" : "email") + " campaign with " + campaign.contacts.length + " eligible Contacts to local storage. It is ready to sync to Salesforce.",
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Campaign could not be saved.";
    log("error", "Local campaign save failed", { salesforceUserId: auth.user.salesforceUserId, error: message });
    return NextResponse.json({ error: "Campaign could not be saved locally. Check that the project folder is writable. " + message }, { status: 500 });
  }
}
