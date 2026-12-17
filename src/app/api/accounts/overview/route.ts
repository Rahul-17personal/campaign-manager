import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { buildAccountFilterWhere } from "@/lib/salesforce/accounts";
import { createContactSearchCursor, readContactSearchCursor, type ContactSearchPage } from "@/lib/salesforce/contact-search-cursor";
import { getAudienceMetricsJob, startAudienceMetricsJob, type AudienceMetricsSummary } from "@/lib/salesforce/audience-metrics";
import { sfFields } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

type AccountListRecord = SfRecord & {
  Name?: string;
  [key: string]: unknown;
};

const querySchema = z.object({
  team: z.string().max(100).default(""),
  campaignType: z.string().max(100).default(""),
  lookbackDays: z.coerce.number().int().min(1).max(730).default(90),
  // Legacy region parameter is accepted as a country alias for older clients.
  region: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  country: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  state: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  timeZone: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  hqRegion: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  industry: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});

const ACCOUNT_PAGE_SIZE = 100;
const FIELD = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;
function safeField(value: string) {
  if (!FIELD.test(value)) throw new Error("Unsafe Salesforce Account field mapping.");
  return value;
}

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "account-overview");
  if (auth.response || !auth.user) return auth.response;

  try {
    const parsed = querySchema.safeParse({
      team: request.nextUrl.searchParams.get("team") ?? "",
      campaignType: request.nextUrl.searchParams.get("campaignType") ?? "",
      lookbackDays: request.nextUrl.searchParams.get("lookbackDays") ?? "90",
      region: request.nextUrl.searchParams.getAll("region"),
      country: request.nextUrl.searchParams.getAll("country"),
      state: request.nextUrl.searchParams.getAll("state"),
      timeZone: request.nextUrl.searchParams.getAll("timeZone"),
      hqRegion: request.nextUrl.searchParams.getAll("hqRegion"),
      industry: request.nextUrl.searchParams.getAll("industry"),
    });
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid filters.", issues: parsed.error.issues }, { status: 400 });
    }

    const lookbackDays = parsed.data.lookbackDays;
    const client = await SalesforceClient.forUser(auth.user.id);
    const cursorId = request.nextUrl.searchParams.get("cursor");
    const a = sfFields.account;
    let page: ContactSearchPage<AccountListRecord>;
    let warnings: string[] = [];
    let metricsJobId: string;
    let metricsStatus: "queued" | "running" | "completed" | "failed";
    let metricsProcessed: number;
    let metricsTotal: number;
    let metricsSummary: AudienceMetricsSummary | null = null;
    let metricsError: string | undefined;

    if (cursorId) {
      page = await readContactSearchCursor<AccountListRecord>(cursorId, auth.user.id, client, "accounts");
      metricsJobId = request.nextUrl.searchParams.get("metricsJobId") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(metricsJobId)) {
        return NextResponse.json({ error: "The Account analytics session is missing. Run Find accounts again." }, { status: 400 });
      }
      const existingJob = getAudienceMetricsJob(metricsJobId, auth.user.id);
      if (!existingJob) {
        return NextResponse.json({ error: "The Account analytics session expired. Run Find accounts again." }, { status: 410 });
      }
      metricsStatus = existingJob.status;
      metricsProcessed = existingJob.processedContacts;
      metricsTotal = existingJob.totalContacts;
      metricsSummary = existingJob.summary;
      metricsError = existingJob.error;
    } else {
      const filters = campaignFilterSchema.parse({
        team: parsed.data.team,
        campaignType: parsed.data.campaignType,
        lookbackDays,
        regions: parsed.data.region,
        countries: parsed.data.country,
        states: parsed.data.state,
        timeZones: parsed.data.timeZone,
        hqRegions: parsed.data.hqRegion,
        industries: parsed.data.industry,
      });
      const where = buildAccountFilterWhere(filters, warnings);
      const select = [...new Set([
        "Id",
        "Name",
        safeField(a.industry),
        safeField(a.region),
        safeField(a.state),
        safeField(a.timeZone),
        safeField(a.hqRegion),
      ])];
      const accountSoql = `SELECT ${select.join(", ")} FROM Account${where ? ` WHERE ${where}` : ""} ORDER BY Name`;
      const firstPage = await client.query<AccountListRecord>(accountSoql);
      page = await createContactSearchCursor(auth.user.id, firstPage, client, ACCOUNT_PAGE_SIZE, "accounts");

      // The cards and per-Account counts must cover every Account matching the
      // search, not just the first 10 rows displayed by the Account table.
      const contactSoql = `SELECT Id, AccountId FROM Contact
        WHERE AccountId IN (SELECT Id FROM Account${where ? ` WHERE ${where}` : ""})
        ORDER BY Id`;
      const contactCount = await client.queryAggregate<{ totalContacts: number }>(
        `SELECT COUNT(Id) totalContacts FROM Contact
          WHERE AccountId IN (SELECT Id FROM Account${where ? ` WHERE ${where}` : ""})`,
      );
      metricsTotal = Number(contactCount.records[0]?.totalContacts ?? 0);
      metricsJobId = startAudienceMetricsJob({
        userId: auth.user.id,
        client,
        contactSoql,
        lookbackDays,
        totalContacts: metricsTotal,
        includeAccountBreakdown: true,
      });
      metricsStatus = metricsTotal === 0 ? "queued" : "running";
      metricsProcessed = 0;
      metricsSummary = null;
    }

    const byAccount = metricsSummary?.byAccount ?? {};
    const accounts = page.records.map((record) => {
      const metric = byAccount[record.Id];
      const complete = metricsStatus === "completed";
      return {
        id: record.Id,
        name: String(record.Name ?? ""),
        industry: String(record[a.industry] ?? ""),
        region: String(record[a.region] ?? ""),
        state: String(record[a.state] ?? ""),
        timeZone: String(record[a.timeZone] ?? ""),
        hqRegion: String(record[a.hqRegion] ?? ""),
        totalContacts: metric?.totalContacts ?? (complete ? 0 : null),
        engagedContacts: metric?.engagedContacts ?? (complete ? 0 : null),
        notEngagedContacts: metric?.notEngagedContacts ?? (complete ? 0 : null),
      };
    });

    return NextResponse.json({
      accounts,
      totalAccounts: page.totalSize,
      nextCursor: page.nextCursor,
      metricsJobId,
      metricsStatus,
      metricsProcessed,
      metricsTotal,
      ...(!cursorId ? { metricsSummary } : {}),
      ...(metricsError ? { metricsError } : {}),
      warnings,
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to search Salesforce Accounts.";
    const status = message === "SEARCH_CURSOR_EXPIRED" ? 410
      : message === "SEARCH_CURSOR_FORBIDDEN" ? 403
      : message === "SEARCH_CURSOR_SCOPE_MISMATCH" ? 400
      : 502;
    log("error", "Account overview search failed", {
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    return NextResponse.json({
      error: message === "SEARCH_CURSOR_EXPIRED"
        ? "This Account result session expired. Run Find accounts again."
        : message,
    }, { status });
  }
}
