import { NextRequest, NextResponse } from "next/server";
import { CampaignChannel, ContactCampaignStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { prisma } from "@/lib/prisma";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { ensureCampaignDatabaseUser } from "@/lib/campaigns/storage";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  contactIds: z.array(z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/)).min(1).max(MAX_CAMPAIGN_CONTACTS),
  lookbackDays: z.number().int().min(1).max(730).default(90),
  filters: z.unknown().optional(),
}).superRefine((value, context) => {
  if (new Set(value.contactIds).size !== value.contactIds.length) {
    context.addIssue({ code: "custom", message: "Duplicate Contact IDs are not allowed.", path: ["contactIds"] });
  }
});

function databaseUnavailable() {
  return NextResponse.json({
    error: "Campaign storage is not available. Start PostgreSQL with docker compose up -d, then run npx prisma migrate deploy and retry.",
  }, { status: 503 });
}

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "campaigns-list");
  if (auth.response || !auth.user) return auth.response;

  try {
    const userId = await ensureCampaignDatabaseUser(auth.user);
    const campaigns = await prisma.campaign.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: { _count: { select: { contacts: true } } },
    });

    return NextResponse.json({
      campaigns: campaigns.map((campaign) => ({
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        salesforceSyncError: campaign.salesforceSyncError,
        contactCount: campaign._count.contacts,
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        salesforceSyncedAt: campaign.salesforceSyncedAt,
      })),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    log("error", "Campaign list failed", { error: error instanceof Error ? error.message : "unknown" });
    return databaseUnavailable();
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
    const filtersResult = campaignFilterSchema.safeParse(parsed.data.filters ?? { lookbackDays });
    if (!filtersResult.success) {
      return NextResponse.json({ error: "Campaign filters are invalid.", issues: filtersResult.error.issues }, { status: 400 });
    }
    const filters = { ...filtersResult.data, lookbackDays };

    const client = await SalesforceClient.forUser(auth.user.id);
    const validation = await validateEmailCampaignSelection(client, contactIds, lookbackDays);
    if (validation.excluded.length || validation.eligibleContacts.length !== contactIds.length) {
      return NextResponse.json({
        error: "Campaign was not saved because one or more selected Contacts are no longer email-eligible. Remove the excluded Contacts and run the check again.",
        eligibleCount: validation.eligibleContacts.length,
        excluded: validation.excluded,
      }, { status: 409 });
    }

    const userId = await ensureCampaignDatabaseUser(auth.user);
    const campaign = await prisma.$transaction(async (tx) => {
      const created = await tx.campaign.create({
        data: {
          userId,
          ownerSalesforceUserId: auth.user.salesforceUserId,
          name,
          team: filters.team || null,
          campaignType: filters.campaignType || null,
          regions: filters.regions,
          industries: filters.industries,
          countries: filters.countries,
          states: filters.states,
          timeZones: filters.timeZones,
          hqRegions: filters.hqRegions,
          filters: {
            team: filters.team,
            campaignType: filters.campaignType,
            countries: filters.countries,
            states: filters.states,
            timeZones: filters.timeZones,
            hqRegions: filters.hqRegions,
            industries: filters.industries,
            lookbackDays,
          } as Prisma.InputJsonValue,
          lookbackDays,
          status: "DRAFT",
          salesforceSyncStatus: "PENDING",
          contacts: {
            create: validation.eligibleContacts.map((contact) => ({
              salesforceContactId: contact.salesforceContactId,
              salesforceAccountId: contact.salesforceAccountId,
              email: contact.email,
              phone: contact.phone,
              firstName: contact.firstName,
              lastName: contact.lastName,
              status: ContactCampaignStatus.SELECTED,
              channel: CampaignChannel.EMAIL,
              emailEngaged: contact.emailEngaged,
              lastEmailActivityAt: contact.lastEmailActivityAt,
              callEngaged: contact.callEngaged,
              lastCallActivityAt: contact.lastCallActivityAt,
              taskEngaged: contact.taskEngaged,
              lastTaskActivityAt: contact.lastTaskActivityAt,
            })),
          },
        },
        include: { _count: { select: { contacts: true } } },
      });

      await tx.auditLog.create({
        data: {
          userId,
          campaignId: created.id,
          action: "CAMPAIGN_SAVED",
          entityType: "Campaign",
          entityId: created.id,
          metadata: {
            contactCount: created._count.contacts,
            channel: "EMAIL",
            lookbackDays,
          },
        },
      });
      return created;
    });

    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        contactCount: campaign._count.contacts,
        createdAt: campaign.createdAt,
      },
      message: `Saved campaign with ${campaign._count.contacts} eligible Contacts. It is ready to sync to Salesforce.`,
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Campaign could not be saved.";
    log("error", "Campaign save failed", { salesforceUserId: auth.user.salesforceUserId, error: message });
    if (/database|Prisma|Can't reach database|ECONNREFUSED/i.test(message)) return databaseUnavailable();
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
