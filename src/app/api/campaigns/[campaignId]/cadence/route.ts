import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, updateLocalCampaign, type LocalCampaignCadence } from "@/lib/campaigns/storage";
import { nextCadenceRunAt } from "@/lib/campaigns/cadence";
import { sanitizeEmailHtml } from "@/lib/email/content";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type RouteContext = { params: Promise<{ campaignId: string }> };

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(180),
  contentType: z.string().trim().min(1).max(120),
  contentBytes: z.string().min(4).max(4_200_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const cadenceSchema = z.object({
  frequency: z.enum(["DAILY", "WEEKLY"]),
  interval: z.number().int().min(1).max(30),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).default([]),
  sendTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timeZone: z.string().trim().min(1).max(100),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  maxRuns: z.number().int().min(1).max(30),
  subject: z.string().trim().min(1).max(255),
  html: z.string().min(1).max(50000),
  cc: z.array(z.string().email()).max(10).default([]),
  bcc: z.array(z.string().email()).max(10).default([]),
  attachments: z.array(attachmentSchema).max(8).default([]),
});
const actionSchema = z.object({ action: z.enum(["pause", "resume", "cancel"]) });

function attachmentBytes(value: string) {
  return Buffer.from(value, "base64").byteLength;
}
function publicCadence(cadence: LocalCampaignCadence) {
  return {
    id: cadence.id,
    status: cadence.status,
    frequency: cadence.frequency,
    interval: cadence.interval,
    daysOfWeek: cadence.daysOfWeek,
    sendTime: cadence.sendTime,
    timeZone: cadence.timeZone,
    startDate: cadence.startDate,
    maxRuns: cadence.maxRuns,
    runCount: cadence.runCount,
    nextRunAt: cadence.nextRunAt,
    lastRunStartedAt: cadence.lastRunStartedAt,
    lastRunAt: cadence.lastRunAt,
    lastRunStatus: cadence.lastRunStatus,
    lastRunSummary: cadence.lastRunSummary,
    lastRunError: cadence.lastRunError,
    createdAt: cadence.createdAt,
    updatedAt: cadence.updatedAt,
  };
}

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-cadence-read");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;
  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    return NextResponse.json({
      campaignId: campaign.id,
      cadence: campaign.emailCadence ? publicCadence(campaign.emailCadence) : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Cadence could not be loaded." }, { status: 500 });
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-cadence-create");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = cadenceSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid cadence settings.", issues: parsed.error.issues }, { status: 400 });

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if ((campaign.channel ?? "EMAIL") !== "EMAIL") {
      return NextResponse.json({ error: "Email cadence is only available for email campaigns." }, { status: 409 });
    }
    if (!campaign.contacts.length || campaign.contacts.length > 50) {
      return NextResponse.json({ error: "A cadence requires between 1 and 50 saved Contacts." }, { status: 400 });
    }
    if (campaign.emailCadence && ["ACTIVE", "RUNNING"].includes(campaign.emailCadence.status)) {
      return NextResponse.json({ error: "This campaign already has an active cadence. Pause or cancel it before creating another." }, { status: 409 });
    }

    const input = parsed.data;
    const cleanHtml = sanitizeEmailHtml(input.html);
    if (!cleanHtml) return NextResponse.json({ error: "The email body is empty after sanitization." }, { status: 400 });
    const totalAttachmentBytes = input.attachments.reduce((total, item) => total + attachmentBytes(item.contentBytes), 0);
    if (totalAttachmentBytes > 2_800_000) {
      return NextResponse.json({ error: "Keep combined attachment size under 2.8 MB." }, { status: 413 });
    }
    const now = new Date();
    const nextRunAt = nextCadenceRunAt({
      frequency: input.frequency,
      interval: input.interval,
      daysOfWeek: input.daysOfWeek,
      sendTime: input.sendTime,
      timeZone: input.timeZone,
      startDate: input.startDate,
    }, now);

    const createdAt = now.toISOString();
    const saved = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
      ...current,
      emailCadence: {
        id: randomUUID(),
        status: "ACTIVE",
        frequency: input.frequency,
        interval: input.interval,
        daysOfWeek: [...new Set(input.daysOfWeek)],
        sendTime: input.sendTime,
        timeZone: input.timeZone,
        startDate: input.startDate,
        maxRuns: input.maxRuns,
        runCount: 0,
        nextRunAt,
        lastRunStartedAt: null,
        lastRunAt: null,
        lastRunStatus: null,
        lastRunSummary: null,
        lastRunError: null,
        createdAt,
        updatedAt: createdAt,
        email: {
          subject: input.subject,
          html: cleanHtml,
          cc: input.cc,
          bcc: input.bcc,
          attachments: input.attachments,
        },
      },
    }));
    if (!saved?.emailCadence) return NextResponse.json({ error: "Cadence could not be saved." }, { status: 500 });
    return NextResponse.json({
      cadence: publicCadence(saved.emailCadence),
      message: "Email cadence saved. The first automatic send is scheduled for " + new Date(nextRunAt).toLocaleString("en-IN", { timeZone: input.timeZone }) + ".",
    }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Cadence could not be saved." }, { status: 400 });
  }
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-cadence-update");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Choose pause, resume or cancel." }, { status: 400 });

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    const cadence = campaign.emailCadence;
    if (!cadence) return NextResponse.json({ error: "This campaign does not have a cadence." }, { status: 404 });

    let nextRunAt = cadence.nextRunAt;
    let status = cadence.status;
    if (parsed.data.action === "pause") {
      if (status !== "ACTIVE") return NextResponse.json({ error: "A cadence can only be paused between scheduled runs. Wait for the current run to finish." }, { status: 409 });
      status = "PAUSED";
    } else if (parsed.data.action === "resume") {
      if (status !== "PAUSED" && status !== "FAILED") return NextResponse.json({ error: "Only a paused or failed cadence can be resumed." }, { status: 409 });
      if (cadence.runCount >= cadence.maxRuns) return NextResponse.json({ error: "This cadence has already reached its maximum number of sends." }, { status: 409 });
      nextRunAt = nextCadenceRunAt(cadence, new Date());
      status = "ACTIVE";
    } else {
      if (status === "RUNNING") return NextResponse.json({ error: "A cadence run is in progress. Pause or cancel it after the current run finishes." }, { status: 409 });
      status = "CANCELLED";
      nextRunAt = null;
    }

    const saved = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
      ...current,
      emailCadence: current.emailCadence ? {
        ...current.emailCadence,
        status,
        nextRunAt,
        updatedAt: new Date().toISOString(),
      } : null,
    }));
    if (!saved?.emailCadence) return NextResponse.json({ error: "Cadence could not be updated." }, { status: 500 });
    return NextResponse.json({
      cadence: publicCadence(saved.emailCadence),
      message: "Cadence " + parsed.data.action + "d successfully.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Cadence could not be updated." }, { status: 400 });
  }
}
