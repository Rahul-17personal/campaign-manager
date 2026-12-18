import { NextRequest, NextResponse } from "next/server";
import { env } from "@/lib/env";
import {
  claimLocalOrumCallEvent,
  completeLocalOrumCallEvent,
  failLocalOrumCallEvent,
  getLocalCampaignById,
} from "@/lib/campaigns/storage";
import { getSalesforceUserBySalesforceUserId } from "@/lib/auth/user-store";
import { SalesforceClient } from "@/lib/salesforce/client";
import { logOrumCallToSalesforce } from "@/lib/orum/salesforce-task";
import { parseOrumCallDisposition, verifyOrumWebhookSignature } from "@/lib/orum/webhook";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

function normalizedPhone(value: string) {
  return value.replace(/\D/g, "");
}

function phonesMatch(left: string, right: string) {
  const a = normalizedPhone(left);
  const b = normalizedPhone(right);
  return Boolean(a && b && a === b);
}

export async function POST(request: NextRequest) {
  if (env.ORUM_ENABLED !== "true") {
    return NextResponse.json({ error: "Orum integration is disabled. Set ORUM_ENABLED=true and restart the app." }, { status: 503 });
  }
  if (!env.ORUM_WEBHOOK_SIGNING_KEY.trim()) {
    return NextResponse.json({ error: "Orum webhook signing key is not configured on this server." }, { status: 503 });
  }

  const rawBody = await request.text();
  if (rawBody.length > 512 * 1024) {
    return NextResponse.json({ error: "Orum webhook payload exceeds the 512 KB limit." }, { status: 413 });
  }

  const signature = request.headers.get("x-webhook-signature");
  if (!verifyOrumWebhookSignature(rawBody, signature, env.ORUM_WEBHOOK_SIGNING_KEY)) {
    log("warn", "Rejected Orum webhook with invalid signature", { path: request.nextUrl.pathname });
    return NextResponse.json({ error: "Invalid or expired Orum webhook signature." }, { status: 401 });
  }

  let envelope: unknown;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Orum webhook body is not valid JSON." }, { status: 400 });
  }

  if (envelope && typeof envelope === "object" && "test" in envelope && (envelope as { test?: unknown }).test === true) {
    return NextResponse.json({ received: true, test: true, message: "Orum webhook signature verified. Test events are not written to Salesforce." });
  }

  let call;
  try {
    call = parseOrumCallDisposition(rawBody);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Orum call event is invalid." }, { status: 422 });
  }
  if (!call) {
    return NextResponse.json({ received: true, ignored: true, message: "The Orum event type is not handled by this endpoint." });
  }

  let campaignId: string | null = call.campaignManagerCampaignId;
  try {
    const campaign = await getLocalCampaignById(campaignId);
    if (!campaign || campaign.channel !== "CALL") {
      return NextResponse.json({ error: "The referenced Campaign Manager calling campaign was not found." }, { status: 404 });
    }
    if (call.salesforceCampaignId && campaign.salesforceCampaignId
      && call.salesforceCampaignId !== campaign.salesforceCampaignId) {
      return NextResponse.json({ error: "The webhook Salesforce Campaign ID does not match the saved calling campaign." }, { status: 409 });
    }

    const savedContact = campaign.contacts.find((contact) => contact.salesforceContactId === call.salesforceContactId);
    if (!savedContact) {
      return NextResponse.json({ error: "The Salesforce Contact ID in this Orum event is not a member of the referenced calling campaign." }, { status: 409 });
    }
    if (call.mobilePhone && savedContact.mobilePhone && !phonesMatch(call.mobilePhone, savedContact.mobilePhone)) {
      return NextResponse.json({ error: "The phone number reported by Orum does not match the saved Salesforce MobilePhone for this Contact." }, { status: 409 });
    }

    const claim = await claimLocalOrumCallEvent(campaign.id, {
      eventKey: call.eventKey,
      salesforceContactId: call.salesforceContactId,
      occurredAt: call.occurredAt,
      receivedAt: new Date().toISOString(),
      disposition: call.disposition,
      durationSeconds: call.durationSeconds,
      notes: call.notes,
      objections: call.objections,
      recordingUrl: call.recordingUrl,
      transcript: call.transcript,
    });

    if (claim.state === "DUPLICATE") {
      return NextResponse.json({ received: true, duplicate: true, message: "This Orum call event has already been processed." });
    }
    if (claim.state === "BUSY" || !claim.campaign) {
      return NextResponse.json({ error: "This Orum call event is already being processed. Retry the webhook shortly." }, { status: 409 });
    }

    const appUser = await getSalesforceUserBySalesforceUserId(claim.campaign.ownerSalesforceUserId);
    if (!appUser) throw new Error("The Salesforce campaign owner must sign in to Campaign Manager again before call activities can be logged.");

    const client = await SalesforceClient.forUser(appUser.id);
    const task = await logOrumCallToSalesforce(client, claim.campaign, call);
    await completeLocalOrumCallEvent(campaign.id, call.eventKey, task.taskId);

    log("info", "Orum call disposition processed", {
      campaignId: campaign.id,
      salesforceContactId: call.salesforceContactId,
      salesforceTaskId: task.taskId,
      taskCreated: task.created,
      disposition: call.disposition,
    });

    return NextResponse.json({
      received: true,
      campaignId: campaign.id,
      salesforceContactId: call.salesforceContactId,
      salesforceTaskId: task.taskId,
      salesforceTaskCreated: task.created,
      disposition: call.disposition,
      message: task.created
        ? "Orum call disposition saved and a Salesforce Task was created."
        : "Orum call disposition saved. An existing native Orum Salesforce Task was reused to avoid duplicate activity.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Orum call disposition processing failed.";
    if (campaignId) await failLocalOrumCallEvent(campaignId, call.eventKey, message).catch(() => undefined);
    log("error", "Orum webhook processing failed", { campaignId, error: message });
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
