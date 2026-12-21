import {
  claimDueLocalCampaignCadence,
  listDueLocalCampaigns,
  updateLocalCampaign,
  type LocalCampaign,
  type LocalCampaignCadence,
} from "@/lib/campaigns/storage";
import { getSalesforceUserBySalesforceUserId } from "@/lib/auth/user-store";
import { SalesforceClient } from "@/lib/salesforce/client";
import { validateEmailCampaignSelection } from "@/lib/campaigns/validate-email-selection";
import { nextCadenceRunAt } from "@/lib/campaigns/cadence";
import { verifyPowerAutomateFlow, sendPowerAutomateMail } from "@/lib/email/power-automate-client";
import { personalizeEmailText, sanitizeEmailHtml } from "@/lib/email/content";
import { log } from "@/lib/logger";

let cadenceTickRunning = false;

function mergeText(
  value: string,
  contact: {
    firstName: string | null;
    lastName: string | null;
    email: string;
    accountName: string | null;
    accountIndustry: string | null;
  },
  campaignName: string,
  senderName: string,
) {
  return personalizeEmailText(value, contact, campaignName, senderName);
}

async function updateCampaign(
  campaign: LocalCampaign,
  update: (current: LocalCampaign) => LocalCampaign,
) {
  return updateLocalCampaign(
    campaign.id,
    campaign.ownerSalesforceOrgId,
    campaign.ownerSalesforceUserId,
    update,
  );
}

async function markCadenceFailed(campaign: LocalCampaign, error: string) {
  const now = new Date().toISOString();
  await updateCampaign(campaign, (current) => ({
    ...current,
    contacts: current.contacts.map((contact) => contact.emailSendStatus === "SENDING"
      ? {
          ...contact,
          emailSendStatus: "UNKNOWN",
          emailSendError: "The cadence stopped while this email was being processed. Check Outlook Sent Items before resuming.",
        }
      : contact),
    emailCadence: current.emailCadence ? {
      ...current.emailCadence,
      status: "FAILED",
      nextRunAt: null,
      lastRunAt: now,
      lastRunStatus: "FAILED",
      lastRunError: error.slice(0, 1000),
      updatedAt: now,
    } : null,
  }));
  log("error", "Email cadence run failed", { campaignId: campaign.id, error });
}

async function executeCadenceRun(campaign: LocalCampaign) {
  const cadence = campaign.emailCadence;
  if (!cadence || cadence.status !== "RUNNING") return;

  try {
    const appUser = await getSalesforceUserBySalesforceUserId(campaign.ownerSalesforceUserId);
    if (!appUser || appUser.salesforceOrgId !== campaign.ownerSalesforceOrgId) {
      throw new Error("The campaign owner's Salesforce session is unavailable. Sign in again, then resume this cadence.");
    }
    const sender = await verifyPowerAutomateFlow();
    if (!sender) throw new Error("Power Automate is not configured. Check the sender flow settings before resuming this cadence.");

    const contactIds = campaign.contacts.map((contact) => contact.salesforceContactId);
    if (!contactIds.length || contactIds.length > 50) {
      throw new Error("The saved campaign must contain between 1 and 50 Contacts.");
    }

    const client = await SalesforceClient.forUser(appUser.id);
    const eligibility = await validateEmailCampaignSelection(client, contactIds, campaign.lookbackDays);
    const eligibleById = new Map(eligibility.eligibleContacts.map((contact) => [contact.salesforceContactId, contact]));
    const excludedById = new Map(eligibility.excluded.map((contact) => [contact.id, contact]));
    const attachments = cadence.email.attachments.map((attachment) => ({
      name: attachment.name,
      contentBytes: attachment.contentBytes,
    }));

    let acceptedCount = 0;
    let failedCount = 0;
    let skippedCount = eligibility.excluded.length;
    let unknownCount = 0;

    // Store skips from the fresh eligibility check before attempting delivery.
    if (eligibility.excluded.length) {
      await updateCampaign(campaign, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => {
          const excluded = excludedById.get(contact.salesforceContactId);
          return excluded ? {
            ...contact,
            emailSendStatus: "SKIPPED",
            emailSendError: excluded.reasons.join(" ").slice(0, 800),
          } : contact;
        }),
      }));
    }

    for (const savedContact of campaign.contacts) {
      const currentContact = eligibleById.get(savedContact.salesforceContactId);
      if (!currentContact) continue;

      const marked = await updateCampaign(campaign, (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
          ? { ...contact, emailSendStatus: "SENDING", emailSendError: null }
          : contact),
      }));
      if (!marked) throw new Error("Campaign could not be updated while the cadence was sending.");

      const contactContext = {
        firstName: currentContact.firstName,
        lastName: currentContact.lastName,
        email: currentContact.email,
        accountName: currentContact.accountName,
        accountIndustry: currentContact.accountIndustry,
      };
      const subject = mergeText(cadence.email.subject, contactContext, campaign.name, sender.displayName);
      const html = sanitizeEmailHtml(mergeText(cadence.email.html, contactContext, campaign.name, sender.displayName));

      try {
        await sendPowerAutomateMail(sender, {
          to: currentContact.email,
          cc: cadence.email.cc,
          bcc: cadence.email.bcc,
          subject,
          html,
          attachments,
        });
        acceptedCount += 1;
        const sentAt = new Date().toISOString();
        await updateCampaign(campaign, (current) => ({
          ...current,
          contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
            ? { ...contact, email: currentContact.email, emailSendStatus: "ACCEPTED", emailSentAt: sentAt, emailSendError: null }
            : contact),
        }));
      } catch (error) {
        const statusCode = typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : 0;
        const ambiguous = statusCode === 0 || statusCode >= 500;
        const status = ambiguous ? "UNKNOWN" : "FAILED";
        if (ambiguous) unknownCount += 1;
        else failedCount += 1;
        const message = error instanceof Error ? error.message : "Power Automate or Outlook rejected the message.";
        await updateCampaign(campaign, (current) => ({
          ...current,
          contacts: current.contacts.map((contact) => contact.salesforceContactId === savedContact.salesforceContactId
            ? { ...contact, emailSendStatus: status, emailSendError: message.slice(0, 800) }
            : contact),
        }));
      }
    }

    const completedAt = new Date().toISOString();
    const nextRunCount = cadence.runCount + 1;
    const mustPauseForUncertainDelivery = unknownCount > 0;
    const nextStatus: LocalCampaignCadence["status"] = mustPauseForUncertainDelivery
      ? "PAUSED"
      : nextRunCount >= cadence.maxRuns
        ? "COMPLETED"
        : "ACTIVE";
    const nextRunAt = nextStatus === "ACTIVE"
      ? nextCadenceRunAt(cadence, new Date(completedAt))
      : null;
    const lastRunStatus: NonNullable<LocalCampaignCadence["lastRunStatus"]> =
      failedCount > 0 || unknownCount > 0 ? "PARTIAL" : "COMPLETED";

    await updateCampaign(campaign, (current) => ({
      ...current,
      emailCadence: current.emailCadence ? {
        ...current.emailCadence,
        status: nextStatus,
        runCount: nextRunCount,
        nextRunAt,
        lastRunStartedAt: cadence.lastRunStartedAt,
        lastRunAt: completedAt,
        lastRunStatus,
        lastRunSummary: {
          attemptedCount: eligibility.eligibleContacts.length,
          acceptedCount,
          failedCount,
          skippedCount,
          unknownCount,
        },
        lastRunError: mustPauseForUncertainDelivery
          ? "At least one message has uncertain delivery. Check Outlook Sent Items before resuming to prevent duplicate emails."
          : failedCount > 0
            ? "Some messages failed. They are recorded in the run summary; the next scheduled run will still follow the configured cadence."
            : null,
        updatedAt: completedAt,
      } : null,
    }));

    log("info", "Email cadence run completed", {
      campaignId: campaign.id,
      cadenceId: cadence.id,
      runNumber: nextRunCount,
      acceptedCount,
      failedCount,
      skippedCount,
      unknownCount,
      nextStatus,
      nextRunAt,
    });
  } catch (error) {
    await markCadenceFailed(
      campaign,
      error instanceof Error ? error.message : "Email cadence could not be executed.",
    );
  }
}

export async function runDueCampaignCadences() {
  if (cadenceTickRunning) return;
  cadenceTickRunning = true;
  try {
    const now = new Date().toISOString();
    const dueCampaigns = await listDueLocalCampaigns(now);
    for (const dueCampaign of dueCampaigns) {
      // In local memory-auth mode, wait for the campaign owner to sign in after
      // a server restart rather than marking a healthy schedule as failed.
      const owner = await getSalesforceUserBySalesforceUserId(dueCampaign.ownerSalesforceUserId);
      if (!owner || owner.salesforceOrgId !== dueCampaign.ownerSalesforceOrgId) continue;
      const claimed = await claimDueLocalCampaignCadence(dueCampaign.id, new Date().toISOString());
      if (claimed) await executeCadenceRun(claimed);
    }
  } catch (error) {
    log("error", "Email cadence scheduler tick failed", {
      error: error instanceof Error ? error.message : "Unknown scheduler error.",
    });
  } finally {
    cadenceTickRunning = false;
  }
}

type CadenceGlobal = typeof globalThis & {
  __campaignManagerCadenceTimer?: ReturnType<typeof setInterval>;
};

export function startCampaignCadenceRunner() {
  const globalState = globalThis as CadenceGlobal;
  if (globalState.__campaignManagerCadenceTimer) return;
  // A short poll keeps local schedules accurate to within one minute.
  globalState.__campaignManagerCadenceTimer = setInterval(() => {
    void runDueCampaignCadences();
  }, 30_000);
  void runDueCampaignCadences();
}
