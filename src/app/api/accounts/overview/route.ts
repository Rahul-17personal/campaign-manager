import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { buildAccountFilterWhere } from "@/lib/salesforce/accounts";
import { createContactSearchCursor, readContactSearchCursor, type ContactSearchPage } from "@/lib/salesforce/contact-search-cursor";
import { startAudienceMetricsJob } from "@/lib/salesforce/audience-metrics";
import { soqlIn } from "@/lib/salesforce/field-map";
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
  region: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  industry: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});

const ACCOUNT_PAGE_SIZE = 10;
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
      industry: request.nextUrl.searchParams.getAll("industry"),
    });
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid filters.", issues: parsed.error.issues }, { status: 400 });
    }

    const lookbackDays = parsed.data.lookbackDays;
    const client = await SalesforceClient.forUser(auth.user.id);
    const cursorId = request.nextUrl.searchParams.get("cursor");
    let page: ContactSearchPage<AccountListRecord>;

    if (cursorId) {
      page = await readContactSearchCursor<AccountListRecord>(cursorId, auth.user.id, client, "accounts");
    } else {
      const filters = campaignFilterSchema.parse({
        team: parsed.data.team,
        campaignType: parsed.data.campaignType,
        lookbackDays,
        regions: parsed.data.region,
        industries: parsed.data.industry,
      });
      const warnings: string[] = [];
      const where = buildAccountFilterWhere(filters, warnings);
      const a = sfFields.account;
      const select = [...new Set([
        "Id",
        "Name",
        safeField(a.industry),
        safeField(a.region),
        safeField(a.state),
      ])];
      const soql = `SELECT ${select.join(", ")} FROM Account${where ? ` WHERE ${where}` : ""} ORDER BY Name`;
      const firstPage = await client.query<AccountListRecord>(soql);
      page = await createContactSearchCursor(auth.user.id, firstPage, client, ACCOUNT_PAGE_SIZE, "accounts");
    }

    const accountIds = page.records.map((account) => account.Id);
    const contactSoql = accountIds.length
      ? `SELECT Id, AccountId FROM Contact WHERE AccountId IN ${soqlIn(accountIds)} ORDER BY Id`
      : "SELECT Id, AccountId FROM Contact WHERE Id = null ORDER BY Id";
    const contactCount = accountIds.length
      ? await client.queryAggregate<{ totalContacts: number }>(
          `SELECT COUNT(Id) totalContacts FROM Contact WHERE AccountId IN ${soqlIn(accountIds)}`,
        )
      : { records: [{ totalContacts: 0 }] };
    const totalContacts = Number(contactCount.records[0]?.totalContacts ?? 0);

    const metricsJobId = startAudienceMetricsJob({
      userId: auth.user.id,
      client,
      contactSoql,
      lookbackDays,
      totalContacts,
      includeAccountBreakdown: true,
    });

    const a = sfFields.account;
    const accounts = page.records.map((record) => ({
      id: record.Id,
      name: String(record.Name ?? ""),
      industry: String(record[a.industry] ?? ""),
      region: String(record[a.region] ?? ""),
      state: String(record[a.state] ?? ""),
      totalContacts: null as number | null,
      engagedContacts: null as number | null,
      notEngagedContacts: null as number | null,
    }));

    return NextResponse.json({
      accounts,
      totalAccounts: page.totalSize,
      nextCursor: page.nextCursor,
      metricsJobId,
      metricsStatus: "queued",
      metricsProcessed: 0,
      metricsTotal: totalContacts,
      warnings: [],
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
