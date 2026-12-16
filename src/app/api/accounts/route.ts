import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { SalesforceClient } from "@/lib/salesforce/client";
import { findAccounts } from "@/lib/salesforce/accounts";
import { calculateEngagement } from "@/lib/salesforce/engagement";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
const querySchema = z.object({
  team: z.string().max(100).default(""),
  campaignType: z.string().max(100).default(""),
  lookbackDays: z.coerce.number().int().min(1).max(730).default(90),
  offset: z.coerce.number().int().min(0).max(50000).default(0),
  region: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  industry: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
});

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "accounts-search");
  if (auth.response || !auth.user) return auth.response;
  try {
    const parsed = querySchema.safeParse({
      team: request.nextUrl.searchParams.get("team") ?? "",
      campaignType: request.nextUrl.searchParams.get("campaignType") ?? "",
      lookbackDays: request.nextUrl.searchParams.get("lookbackDays") ?? "90",
      offset: request.nextUrl.searchParams.get("offset") ?? "0",
      region: request.nextUrl.searchParams.getAll("region"),
      industry: request.nextUrl.searchParams.getAll("industry"),
    });
    if (!parsed.success) return NextResponse.json({ error: "Invalid filters.", issues: parsed.error.issues }, { status: 400 });
    const filters = campaignFilterSchema.parse({
      team: parsed.data.team, campaignType: parsed.data.campaignType,
      lookbackDays: parsed.data.lookbackDays,
      regions: parsed.data.region, industries: parsed.data.industry,
    });
    const client = await SalesforceClient.forUser(auth.user.id);
    const result = await findAccounts(client, filters, parsed.data.offset);
    const ids = result.accounts.flatMap((account) => account.contacts.map((contact) => contact.id));
    const engagement = await calculateEngagement(client, ids, filters.lookbackDays);
    const contacts = result.accounts.flatMap((account) => account.contacts.map((contact) => ({
      ...contact,
      engagement: engagement[contact.id],
      engaged: Boolean(engagement[contact.id]?.emailEngaged || engagement[contact.id]?.callEngaged || engagement[contact.id]?.taskEngaged),
    })));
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
    return NextResponse.json({ ...result, contacts, summary });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to query Salesforce.";
    log("error", "Account search failed", { salesforceUserId: auth.user.salesforceUserId, error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}