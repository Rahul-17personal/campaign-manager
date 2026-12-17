import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { SalesforceClient } from "@/lib/salesforce/client";
import { prepareContactSearch, mapContactSearchRecords, type ContactSearchRecord } from "@/lib/salesforce/accounts";
import { createContactSearchCursor, readContactSearchCursor, type ContactSearchPage } from "@/lib/salesforce/contact-search-cursor";
import { calculateEngagement } from "@/lib/salesforce/engagement";
import { startAudienceMetricsJob } from "@/lib/salesforce/audience-metrics";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const querySchema = z.object({
  team: z.string().max(100).default(""),
  campaignType: z.string().max(100).default(""),
  lookbackDays: z.coerce.number().int().min(1).max(730).default(90),
  region: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  industry: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "accounts-search");
  if (auth.response || !auth.user) return auth.response;

  try {
    const lookbackParsed = z.coerce.number().int().min(1).max(730).safeParse(
      request.nextUrl.searchParams.get("lookbackDays") ?? "90",
    );
    if (!lookbackParsed.success) {
      return NextResponse.json({ error: "Invalid engagement lookback." }, { status: 400 });
    }
    const lookbackDays = lookbackParsed.data;

    const client = await SalesforceClient.forUser(auth.user.id);
    const cursorId = request.nextUrl.searchParams.get("cursor");
    let page: ContactSearchPage<ContactSearchRecord>;
    let warnings: string[] = [];
    let totalAccounts: number | null = null;
    let metricsJobId: string | null = null;
    let fields: Awaited<ReturnType<typeof prepareContactSearch>>["fields"];

    if (cursorId) {
      page = await readContactSearchCursor<ContactSearchRecord>(cursorId, auth.user.id, client);
      // Cursor pages use the same fixed field mapping as the search that created the
      // query locator. Rebuild mapping from the signed-in user's current Contact describe.
      const prepared = await prepareContactSearch(client, {
        team: "", campaignType: "", regions: [], industries: [], lookbackDays,
      });
      fields = prepared.fields;
      warnings = prepared.warnings;
    } else {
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

      const filters = campaignFilterSchema.parse({
        team: parsed.data.team,
        campaignType: parsed.data.campaignType,
        lookbackDays,
        regions: parsed.data.region,
        industries: parsed.data.industry,
      });
      const prepared = await prepareContactSearch(client, filters);
      fields = prepared.fields;
      warnings = prepared.warnings;
      const firstPage = await client.query<ContactSearchRecord>(prepared.soql);
      const accountCountResult = await client.queryAggregate<{ accountCount: number }>(prepared.accountCountSoql);
      totalAccounts = Number(accountCountResult.records[0]?.accountCount ?? 0);

      // Metrics run over a separate Salesforce query locator and never depend on
      // which contact pages the user has loaded into the table.
      metricsJobId = startAudienceMetricsJob({
        userId: auth.user.id,
        client,
        contactSoql: prepared.soql,
        lookbackDays,
        totalContacts: firstPage.totalSize,
      });
      page = await createContactSearchCursor(auth.user.id, firstPage, client);
    }

    const mapped = mapContactSearchRecords(page.records, fields);
    const contactIds = mapped.contacts.map((contact) => String(contact.id));
    const engagement = await calculateEngagement(client, contactIds, lookbackDays);
    const contacts = mapped.contacts.map((contact) => {
      const activity = engagement[String(contact.id)];
      return {
        ...contact,
        engagement: activity,
        engaged: Boolean(activity?.emailEngaged || activity?.callEngaged || activity?.taskEngaged),
      };
    });

    const summary = {
      totalContacts: contacts.length,
      engaged: contacts.filter((item) => item.engaged).length,
      notEngaged: contacts.filter((item) => !item.engaged).length,
      emailEngaged: contacts.filter((item) => item.engagement.emailEngaged).length,
      callEngaged: contacts.filter((item) => item.engagement.callEngaged).length,
      taskEngaged: contacts.filter((item) => item.engagement.taskEngaged).length,
      excludedFromEmail: contacts.filter((item) => item.hasOptedOutOfEmail).length,
      excludedFromCalling: contacts.filter((item) => item.doNotCall).length,
    };

    return NextResponse.json({
      accounts: mapped.accounts,
      contacts,
      totalSize: page.totalSize,
      ...(totalAccounts !== null ? { totalAccounts } : {}),
      ...(metricsJobId ? { metricsJobId, metricsStatus: "queued", metricsProcessed: 0, metricsTotal: page.totalSize } : {}),
      loadedCount: contacts.length,
      nextCursor: page.nextCursor,
      warnings,
      summary,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to query Salesforce.";
    const status = message === "SEARCH_CURSOR_EXPIRED" ? 410 : message === "SEARCH_CURSOR_FORBIDDEN" ? 403 : 502;
    log("error", "Account search failed", {
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    return NextResponse.json({
      error: message === "SEARCH_CURSOR_EXPIRED"
        ? "This search session expired. Please run Find accounts again."
        : message,
    }, { status });
  }
}
