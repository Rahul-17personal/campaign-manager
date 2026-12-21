import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, claimLocalCampaignEmailSend, updateLocalCampaign } from "@/lib/campaigns/storage";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { verifyPowerAutomateFlow, sendPowerAutomateMail, type PowerAutomateAttachment } from "@/lib/email/power-automate-client";
import { personalizeEmailText, sanitizeEmailHtml } from "@/lib/email/content";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(180),
  contentType: z.string().trim().min(1).max(120),
  contentBytes: z.string().min(4).max(4_200_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const sendSchema = z.object({
  subject: z.string().trim().min(1).max(255),
  html: z.string().min(1).max(50000),
  cc: z.array(z.string().email()).max(10).default([]),
  bcc: z.array(z.string().email()).max(10).default([]),
  attachments: z.array(attachmentSchema).max(8).default([]),
});

function attachmentBytes(value: string) {
  return Buffer.from(value, "base64").byteLength;
}

function mergeText(value: string, contact: {
  firstName: string | null;
  lastName: string | null;
  email: string;
  accountName: string | null;
  accountIndustry: string | null;
}, campaignName: string, senderName: string) {
  return personalizeEmailText(value, contact, campaignName, senderName);
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-email-send");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;

  const body = await request.json().catch(() => null);
  const parsed = sendSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid email draft or recipients.", issues: parsed.error.issues }, { status: 400 });
  }

  const { subject, html, cc, bcc, attachments } = parsed.data;
  const sanitizedHtml = sanitizeEmailHtml(html);
  if (!sanitizedHtml) return NextResponse.json({ error: "The email body is empty after removing unsupported HTML." }, { status: 400 });
  const totalAttachmentBytes = attachments.reduce((total, item) => total + attachmentBytes(item.contentBytes), 0);
  // The Power Automate Outlook connector supports regular file attachments.
  if (totalAttachmentBytes > 2_800_000) {
    return NextResponse.json({ error: "Keep the combined photo and attachment size under 2.8 MB for this Power Automate flow." }, { status: 413 });
  }

  let claim: Awaited<ReturnType<typeof claimLocalCampaignEmailSend>> | null = null;
  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if ((campaign.channel ?? "EMAIL") !== "EMAIL") {
      return NextResponse.json({ error: "Email sending is disabled for Calling campaigns." }, { status: 409 });
    }
    if (campaign.emailCadence?.status === "RUNNING") {
      return NextResponse.json({ error: "An automatic cadence run is in progress. Wait for it to finish before starting a manual send." }, { status: 409 });
    }
    if (!campaign.contacts.length || campaign.contacts.length > MAX_CAMPAIGN_CONTACTS) {
      return NextResponse.json({ error: "A personalized email batch must contain between 1 and " + MAX_CAMPAIGN_CONTACTS + " Contacts." }, { status: 400 });
    }

    const powerAutomate = await verifyPowerAutomateFlow();
    if (!powerAutomate) {
      return NextResponse.json({ error: "Set POWER_AUTOMATE_FLOW_URL and POWER_AUTOMATE_SHARED_SECRET in your local .env, then restart npm run dev." }, { status: 409 });
    }

    claim = await claimLocalCampaignEmailSend(campaign.id, auth.user.salesforceOrgId, auth.access.visibility);
    if (!claim.campaign && claim.conflict) {
      return NextResponse.json({ error: "This campaign is already sending. Wait for the current batch to finish." }, { status: 409 });
    }
    if (!claim.campaign) return NextResponse.json({ error: "Campaign could not be locked for sending." }, { status: 409 });

    let claimedCampaign = claim.campaign;
    const strandedIds = claimedCampaign.contacts
      .filter((contact) => contact.emailSendStatus === "SENDING")
      .map((contact) => contact.salesforceContactId);
    if (strandedIds.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => strandedIds.includes(contact.salesforceContactId)
          ? { ...contact, emailSendStatus: "UNKNOWN", emailSendError: "A previous send request stopped while this message was in progress. Check Sent Items before retrying." }
          : contact),
      }));
      claimedCampaign = (await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility)) ?? claimedCampaign;
    }
    const retryableContacts = claimedCampaign.contacts.filter((contact) =>
      !["ACCEPTED", "UNKNOWN", "SENDING", "SKIPPED"].includes(contact.emailSendStatus ?? "NOT_SENT"),
    );
    if (!retryableContacts.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        emailSendStatus: current.contacts.some((contact) => contact.emailSendStatus === "UNKNOWN") ? "PARTIAL" : "COMPLETED",
        emailSendStartedAt: null,
      }));
      return NextResponse.json({
        acceptedCount: 0,
        failedCount: 0,
        skippedCount: claimedCampaign.contacts.filter((contact) => contact.emailSendStatus === "SKIPPED").length,
        unknownCount: claimedCampaign.contacts.filter((contact) => contact.emailSendStatus === "UNKNOWN").length,
        message: "There are no unsent or retryable Contacts in this campaign.",
      });
    }

    const client = await SalesforceClient.forUser(auth.user.id);
    const eligibility = await validateEmailCampaignSelection(
      client,
      retryableContacts.map((contact) => contact.salesforceContactId),
      claimedCampaign.lookbackDays,
    );
    const freshContactById = new Map(eligibility.eligibleContacts.map((contact) => [contact.salesforceContactId, contact]));
    const excludedById = new Map(eligibility.excluded.map((contact) => [contact.id, contact]));

    if (eligibility.excluded.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => {
          const excluded = excludedById.get(contact.salesforceContactId);
          return excluded ? {
            ...contact,
            emailSendStatus: "SKIPPED",
            emailSendError: excluded.reasons.join(" "),
          } : contact;
        }),
      }));
    }

    let acceptedCount = 0;
    let failedCount = 0;
    let skippedCount = eligibility.excluded.length;
    let unknownCount = 0;
    const results: Array<{ contactId: string; name: string; email: string; status: string; message?: string }> = [];

    for (const savedContact of retryableContacts) {
      const currentContact = freshContactById.get(savedContact.salesforceContactId);
      if (!currentContact) {
        const excluded = excludedById.get(savedContact.salesforceContactId);
        results.push({
          contactId: savedContact.salesforceContactId,
          name: [savedContact.firstName, savedContact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
          email: savedContact.email,
          status: "SKIPPED",
          message: excluded?.reasons.join(" ") ?? "Contact did not pass the latest email eligibility check.",
        });
        continue;
      }

      const marked = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
          ? { ...contact, emailSendStatus: "SENDING", emailSendError: null }
          : contact),
      }));
      if (!marked) throw new Error("Campaign disappeared from local storage during email sending.");

      const personalizedSubject = mergeText(subject, currentContact, campaign.name, powerAutomate.displayName);
      const personalizedHtml = sanitizeEmailHtml(mergeText(sanitizedHtml, currentContact, campaign.name, powerAutomate.displayName));
      const flowAttachments: PowerAutomateAttachment[] = attachments.map((attachment) => ({
        name: attachment.name,
        contentBytes: attachment.contentBytes,
      }));

      try {
        await sendPowerAutomateMail(powerAutomate, {
          to: currentContact.email,
          cc,
          bcc,
          subject: personalizedSubject,
          html: personalizedHtml,
          attachments: flowAttachments,
        });
        acceptedCount += 1;
        const sentAt = new Date().toISOString();
        await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
          ...current,
          contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
            ? { ...contact, email: currentContact.email, emailSendStatus: "ACCEPTED", emailSentAt: sentAt, emailSendError: null }
            : contact),
        }));
        results.push({
          contactId: savedContact.salesforceContactId,
          name: [currentContact.firstName, currentContact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
          email: currentContact.email,
          status: "ACCEPTED",
        });
      } catch (error) {
        const statusCode = typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : 0;
        const ambiguous = statusCode === 0 || statusCode >= 500;
        const status = ambiguous ? "UNKNOWN" : "FAILED";
        if (ambiguous) unknownCount += 1;
        else failedCount += 1;
        const message = error instanceof Error ? error.message : "Power Automate or Outlook rejected the message.";
        await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
          ...current,
          contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
            ? { ...contact, emailSendStatus: status, emailSendError: message.slice(0, 800) }
            : contact),
        }));
        results.push({
          contactId: savedContact.salesforceContactId,
          name: [currentContact.firstName, currentContact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
          email: currentContact.email,
          status,
          message: ambiguous
            ? message + " Delivery is uncertain; check Sent Items before retrying."
            : message,
        });
      }
    }

    const updated = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => {
      const outstanding = current.contacts.some((contact) =>
        (contact.emailSendStatus ?? "NOT_SENT") === "NOT_SENT"
        || contact.emailSendStatus === "FAILED"
        || contact.emailSendStatus === "UNKNOWN",
      );
      return {
        ...current,
        emailSendStatus: outstanding ? "PARTIAL" : "COMPLETED",
        emailSendStartedAt: null,
      };
    });

    log("info", "Campaign email batch processed", {
      campaignId,
      salesforceUserId: auth.user.salesforceUserId,
      senderEmail: powerAutomate.senderEmail,
      attempted: retryableContacts.length,
      acceptedCount,
      failedCount,
      skippedCount,
      unknownCount,
    });

    return NextResponse.json({
      campaignId,
      senderEmail: powerAutomate.senderEmail,
      attemptedCount: retryableContacts.length,
      acceptedCount,
      failedCount,
      skippedCount,
      unknownCount,
      remainingCount: updated?.contacts.filter((contact) => ["NOT_SENT", "FAILED"].includes(contact.emailSendStatus ?? "NOT_SENT")).length ?? 0,
      results,
      message: "Power Automate completed " + acceptedCount + " individual Outlook send action(s). Check the sender's Sent Items for final delivery status.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Campaign email sending failed.";
    log("error", "Campaign email batch failed", {
      campaignId,
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    if (claim?.campaign) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility, (current) => ({
        ...current,
        emailSendStatus: "PARTIAL",
        emailSendStartedAt: null,
        contacts: current.contacts.map((contact) => contact.emailSendStatus === "SENDING"
          ? { ...contact, emailSendStatus: "UNKNOWN", emailSendError: "The request stopped during sending. Check Sent Items before retrying." }
          : contact),
      })).catch(() => null);
    }
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
