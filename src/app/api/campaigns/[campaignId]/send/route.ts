import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { getLocalCampaign, claimLocalCampaignEmailSend, updateLocalCampaign } from "@/lib/campaigns/storage";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { getMicrosoftMailbox } from "@/lib/email/mailbox-store";
import { sendGraphMail, type GraphFileAttachment } from "@/lib/email/graph-client";
import { personalizeEmailText, sanitizeEmailHtml } from "@/lib/email/content";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

const attachmentSchema = z.object({
  name: z.string().trim().min(1).max(180),
  contentType: z.string().trim().min(1).max(120),
  contentBytes: z.string().min(4).max(4_200_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  isInline: z.boolean().optional().default(false),
  contentId: z.string().max(120).optional(),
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
  const auth = await apiUser(request, "campaign-email-send");
  if (auth.response || !auth.user) return auth.response;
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
  // Microsoft Graph's simple JSON attachment path is intended for small files.
  // Larger files require an upload-session workflow, which is a later enhancement.
  if (totalAttachmentBytes > 2_800_000) {
    return NextResponse.json({ error: "Keep the combined photo and attachment size under 2.8 MB for this sending workflow." }, { status: 413 });
  }
  if (attachments.some((item) => item.isInline && !item.contentId)) {
    return NextResponse.json({ error: "Every inline image must have a Content ID." }, { status: 400 });
  }

  let claim: Awaited<ReturnType<typeof claimLocalCampaignEmailSend>> | null = null;
  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if (!campaign.contacts.length || campaign.contacts.length > MAX_CAMPAIGN_CONTACTS) {
      return NextResponse.json({ error: "A personalized email batch must contain between 1 and " + MAX_CAMPAIGN_CONTACTS + " Contacts." }, { status: 400 });
    }

    const mailbox = await getMicrosoftMailbox(auth.user);
    if (!mailbox) {
      return NextResponse.json({ error: "Connect your Microsoft 365 mailbox before sending. The email will be sent from that connected mailbox." }, { status: 409 });
    }

    claim = await claimLocalCampaignEmailSend(campaign.id, auth.user.salesforceOrgId, auth.user.salesforceUserId);
    if (!claim.campaign && claim.conflict) {
      return NextResponse.json({ error: "This campaign is already sending. Wait for the current batch to finish." }, { status: 409 });
    }
    if (!claim.campaign) return NextResponse.json({ error: "Campaign could not be locked for sending." }, { status: 409 });

    let claimedCampaign = claim.campaign;
    const strandedIds = claimedCampaign.contacts
      .filter((contact) => contact.emailSendStatus === "SENDING")
      .map((contact) => contact.salesforceContactId);
    if (strandedIds.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => strandedIds.includes(contact.salesforceContactId)
          ? { ...contact, emailSendStatus: "UNKNOWN", emailSendError: "A previous send request stopped while this message was in progress. Check Sent Items before retrying." }
          : contact),
      }));
      claimedCampaign = (await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId)) ?? claimedCampaign;
    }
    const retryableContacts = claimedCampaign.contacts.filter((contact) =>
      !["ACCEPTED", "UNKNOWN", "SENDING", "SKIPPED"].includes(contact.emailSendStatus ?? "NOT_SENT"),
    );
    if (!retryableContacts.length) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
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
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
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

      const marked = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
          ? { ...contact, emailSendStatus: "SENDING", emailSendError: null }
          : contact),
      }));
      if (!marked) throw new Error("Campaign disappeared from local storage during email sending.");

      const personalizedSubject = mergeText(subject, currentContact, campaign.name, mailbox.displayName);
      const personalizedHtml = sanitizeEmailHtml(mergeText(sanitizedHtml, currentContact, campaign.name, mailbox.displayName));
      const graphAttachments: GraphFileAttachment[] = attachments.map((attachment) => ({
        name: attachment.name,
        contentType: attachment.contentType,
        contentBytes: attachment.contentBytes,
        isInline: attachment.isInline,
        contentId: attachment.contentId,
      }));

      try {
        await sendGraphMail(auth.user, {
          to: currentContact.email,
          cc,
          bcc,
          subject: personalizedSubject,
          html: personalizedHtml,
          attachments: graphAttachments,
        });
        acceptedCount += 1;
        const sentAt = new Date().toISOString();
        await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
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
        const message = error instanceof Error ? error.message : "Microsoft Graph rejected the message.";
        await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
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

    const updated = await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => {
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
      mailbox: mailbox.email,
      attempted: retryableContacts.length,
      acceptedCount,
      failedCount,
      skippedCount,
      unknownCount,
    });

    return NextResponse.json({
      campaignId,
      mailbox: mailbox.email,
      attemptedCount: retryableContacts.length,
      acceptedCount,
      failedCount,
      skippedCount,
      unknownCount,
      remainingCount: updated?.contacts.filter((contact) => ["NOT_SENT", "FAILED"].includes(contact.emailSendStatus ?? "NOT_SENT")).length ?? 0,
      results,
      message: "Microsoft 365 accepted " + acceptedCount + " individual email(s). Accepted does not mean delivered; check mailbox Sent Items and delivery reports for final delivery status.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Campaign email sending failed.";
    log("error", "Campaign email batch failed", {
      campaignId,
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    if (claim?.campaign) {
      await updateLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId, (current) => ({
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
