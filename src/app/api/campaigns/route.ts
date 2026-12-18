import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { buildSalesforceCampaignFields, campaignDetailsSchema } from "@/lib/campaigns/campaign-fields";
import { createLocalCampaign, listLocalCampaigns } from "@/lib/campaigns/storage";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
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
  const auth = await apiUser(request, "campaigns-list");
  if (auth.response || !auth.user) return auth.response;

  try {
    const campaigns = await listLocalCampaigns(auth.user.salesforceOrgId, auth.user.salesforceUserId);
    return NextResponse.json({
      campaigns: campaigns.map((campaign) => ({
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        salesforceSyncError: campaign.salesforceSyncError,
        contactCount: campaign.contacts.length,
        emailAcceptedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "ACCEPTED").length,
        emailFailedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "FAILED").length,
        emailSkippedCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "SKIPPED").length,
        emailUnknownCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "UNKNOWN" || contact.emailSendStatus === "SENDING").length,
        emailRemainingCount: campaign.contacts.filter((contact) => contact.emailSendStatus === "NOT_SENT" || contact.emailSendStatus === "FAILED").length,
        emailSendStatus: campaign.emailSendStatus ?? "NOT_STARTED",
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        salesforceSyncedAt: campaign.salesforceSyncedAt,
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
    const { name, contactIds, lookbackDays } = parsed.data;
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
    const validation = await validateEmailCampaignSelection(client, contactIds, lookbackDays);
    if (validation.excluded.length || validation.eligibleContacts.length !== contactIds.length) {
      return NextResponse.json({
        error: "Campaign was not saved because one or more selected Contacts are no longer email-eligible. Remove the excluded Contacts and run the check again.",
        eligibleCount: validation.eligibleContacts.length,
        excluded: validation.excluded,
      }, { status: 409 });
    }

    const campaign = await createLocalCampaign({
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
        firstName: contact.firstName,
        lastName: contact.lastName,
        status: "SELECTED" as const,
        channel: "EMAIL" as const,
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
      })),
    });

    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        contactCount: campaign.contacts.length,
        createdAt: campaign.createdAt,
      },
      message: "Saved campaign with " + campaign.contacts.length + " eligible Contacts to local storage. It is ready to sync to Salesforce.",
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Campaign could not be saved.";
    log("error", "Local campaign save failed", { salesforceUserId: auth.user.salesforceUserId, error: message });
    return NextResponse.json({ error: "Campaign could not be saved locally. Check that the project folder is writable. " + message }, { status: 500 });
  }
}
