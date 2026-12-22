import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type LocalCampaignContact = {
  salesforceContactId: string;
  salesforceAccountId: string | null;
  salesforceCampaignMemberId: string | null;
  accountName: string | null;
  accountIndustry: string | null;
  email: string;
  phone: string | null;
  mobilePhone: string | null;
  firstName: string | null;
  lastName: string | null;
  status: "SELECTED" | "SYNCED_TO_SALESFORCE" | "FAILED";
  channel: "EMAIL" | "CALL";
  emailEngaged: boolean;
  lastEmailActivityAt: string | null;
  callEngaged: boolean;
  lastCallActivityAt: string | null;
  taskEngaged: boolean;
  lastTaskActivityAt: string | null;
  failureReason: string | null;
  emailSendStatus: "NOT_SENT" | "SENDING" | "ACCEPTED" | "FAILED" | "UNKNOWN" | "SKIPPED";
  emailSentAt: string | null;
  emailSendError: string | null;
  callStatus: "NOT_STARTED" | "QUEUED" | "IN_PROGRESS" | "COMPLETED" | "FAILED" | "SKIPPED";
  callAttemptedAt: string | null;
  callResult: string | null;
};

export type LocalOrumCallEvent = {
  eventKey: string;
  salesforceContactId: string;
  occurredAt: string;
  receivedAt: string;
  disposition: string;
  durationSeconds: number | null;
  notes: string | null;
  objections: string | null;
  recordingUrl: string | null;
  transcript: string | null;
  salesforceTaskId: string | null;
  status: "PROCESSING" | "COMPLETED" | "FAILED";
  error: string | null;
};

export type LocalCampaignCadence = {
  id: string;
  status: "ACTIVE" | "PAUSED" | "RUNNING" | "COMPLETED" | "CANCELLED" | "FAILED";
  frequency: "DAILY" | "WEEKLY";
  interval: number;
  daysOfWeek: number[];
  sendTime: string;
  timeZone: string;
  startDate: string;
  maxRuns: number;
  runCount: number;
  nextRunAt: string | null;
  lastRunStartedAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: "COMPLETED" | "PARTIAL" | "FAILED" | null;
  lastRunSummary: {
    attemptedCount: number;
    acceptedCount: number;
    failedCount: number;
    skippedCount: number;
    unknownCount: number;
  } | null;
  lastRunError: string | null;
  createdAt: string;
  updatedAt: string;
  email: {
    subject: string;
    html: string;
    cc: string[];
    bcc: string[];
    attachments: Array<{ name: string; contentType: string; contentBytes: string }>;
  };
};

export type LocalCampaign = {
  id: string;
  channel: "EMAIL" | "CALL";
  ownerSalesforceOrgId: string | null;
  ownerSalesforceUserId: string;
  name: string;
  team: string | null;
  campaignType: string | null;
  regions: string[];
  industries: string[];
  countries: string[];
  states: string[];
  timeZones: string[];
  hqRegions: string[];
  filters: Record<string, unknown>;
  salesforceFields: Record<string, unknown>;
  lookbackDays: number;
  status: "DRAFT" | "READY" | "FAILED";
  salesforceSyncStatus: "PENDING" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED" | "FAILED";
  salesforceCampaignId: string | null;
  salesforceAccountSyncStatus?: "NOT_CHECKED" | "NOT_ENABLED" | "COMPLETED" | "PARTIAL" | "FAILED";
  salesforceAccountSyncError?: string | null;
  salesforceAccountMemberCount?: number;
  salesforceCreateAttemptedAt: string | null;
  salesforceSyncError: string | null;
  salesforceSyncedAt: string | null;
  syncStartedAt: string | null;
  emailSendStatus: "NOT_STARTED" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED";
  emailSendStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
  contacts: LocalCampaignContact[];
  orumCallEvents?: LocalOrumCallEvent[];
  emailCadence?: LocalCampaignCadence | null;
};

type LocalAuditEvent = {
  id: string;
  ownerSalesforceUserId: string;
  campaignId: string;
  action: string;
  createdAt: string;
  metadata: Record<string, unknown>;
};

type LocalCampaignStore = {
  version: 1;
  campaigns: LocalCampaign[];
  auditEvents: LocalAuditEvent[];
};

function dataDirectory() {
  return path.resolve(process.env.CAMPAIGN_DATA_DIR || path.join(process.cwd(), ".local-data"));
}
function dataFile() {
  return path.join(dataDirectory(), "campaigns.json");
}
let operationQueue: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationQueue.then(operation, operation);
  operationQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function readStore(): Promise<LocalCampaignStore> {
  await mkdir(dataDirectory(), { recursive: true });
  try {
    const raw = await readFile(dataFile(), "utf8");
    const parsed = JSON.parse(raw) as Partial<LocalCampaignStore>;
    if (parsed.version !== 1 || !Array.isArray(parsed.campaigns) || !Array.isArray(parsed.auditEvents)) {
      throw new Error("Local campaign store has an unsupported or invalid format.");
    }
    const store = parsed as LocalCampaignStore;
    // Backfill fields for campaign JSON files created before the email workflow.
    for (const campaign of store.campaigns) {
      campaign.orumCallEvents ??= [];
      campaign.emailCadence ??= null;
      campaign.channel ??= "EMAIL";
      campaign.emailSendStatus ??= "NOT_STARTED";
      campaign.emailSendStartedAt ??= null;
      campaign.salesforceAccountSyncStatus ??= "NOT_CHECKED";
      campaign.salesforceAccountSyncError ??= null;
      campaign.salesforceAccountMemberCount ??= 0;
      for (const contact of campaign.contacts) {
        contact.accountName ??= null;
        contact.accountIndustry ??= null;
        contact.mobilePhone ??= null;
        contact.channel ??= campaign.channel;
        contact.callStatus ??= "NOT_STARTED";
        contact.callAttemptedAt ??= null;
        contact.callResult ??= null;
        contact.emailSendStatus ??= "NOT_SENT";
        contact.emailSentAt ??= null;
        contact.emailSendError ??= null;
      }
    }
    return store;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { version: 1, campaigns: [], auditEvents: [] };
    }
    throw error;
  }
}

async function writeStore(store: LocalCampaignStore): Promise<void> {
  await mkdir(dataDirectory(), { recursive: true });
  const temporaryFile = path.join(dataDirectory(), "campaigns." + process.pid + "." + randomUUID() + ".tmp");
  await writeFile(temporaryFile, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temporaryFile, dataFile());
}

export type CampaignVisibilityScope = {
  ownerSalesforceUserIds: string[];
  allOrg?: boolean;
};
type CampaignOwnerScope = string | CampaignVisibilityScope;

function belongsToUser(campaign: LocalCampaign, salesforceOrgId: string | null, ownerScope: CampaignOwnerScope) {
  if (campaign.ownerSalesforceOrgId !== salesforceOrgId) return false;
  if (typeof ownerScope === "string") return campaign.ownerSalesforceUserId === ownerScope;
  if (ownerScope.allOrg) return salesforceOrgId !== null;
  return ownerScope.ownerSalesforceUserIds.includes(campaign.ownerSalesforceUserId);
}

export async function listLocalCampaigns(
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
): Promise<LocalCampaign[]> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns
      .filter((campaign) => belongsToUser(campaign, salesforceOrgId, ownerScope))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

export async function createLocalCampaign(
  input: Omit<LocalCampaign, "id" | "createdAt" | "updatedAt" | "orumCallEvents"> & { orumCallEvents?: LocalOrumCallEvent[] },
): Promise<LocalCampaign> {
  return serialize(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const campaign: LocalCampaign = {
      ...input,
      orumCallEvents: input.orumCallEvents ?? [],
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    store.campaigns.push(campaign);
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: input.ownerSalesforceUserId,
      campaignId: campaign.id,
      action: "CAMPAIGN_SAVED",
      createdAt: now,
      metadata: { contactCount: campaign.contacts.length, channel: campaign.channel, lookbackDays: campaign.lookbackDays },
    });
    await writeStore(store);
    return campaign;
  });
}

export async function getLocalCampaignById(campaignId: string): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns.find((campaign) => campaign.id === campaignId) ?? null;
  });
}

export async function claimLocalOrumCallEvent(
  campaignId: string,
  event: Omit<LocalOrumCallEvent, "status" | "error" | "salesforceTaskId">,
): Promise<{ campaign: LocalCampaign | null; state: "CLAIMED" | "DUPLICATE" | "BUSY" }> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find((item) => item.id === campaignId && item.channel === "CALL");
    if (!campaign) return { campaign: null, state: "DUPLICATE" as const };
    campaign.orumCallEvents ??= [];
    const existing = campaign.orumCallEvents.find((item) => item.eventKey === event.eventKey);
    if (existing?.status === "COMPLETED") return { campaign, state: "DUPLICATE" as const };
    if (existing?.status === "PROCESSING" && Date.now() - Date.parse(existing.receivedAt) < 10 * 60 * 1000) {
      return { campaign: null, state: "BUSY" as const };
    }
    if (existing) {
      Object.assign(existing, event, { status: "PROCESSING", error: null, salesforceTaskId: null });
    } else {
      campaign.orumCallEvents.push({
        ...event,
        status: "PROCESSING",
        error: null,
        salesforceTaskId: null,
      });
    }
    campaign.updatedAt = new Date().toISOString();
    await writeStore(store);
    return { campaign, state: "CLAIMED" as const };
  });
}

export async function completeLocalOrumCallEvent(
  campaignId: string,
  eventKey: string,
  salesforceTaskId: string | null,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find((item) => item.id === campaignId && item.channel === "CALL");
    if (!campaign) return null;
    const event = (campaign.orumCallEvents ?? []).find((item) => item.eventKey === eventKey);
    if (!event) return null;
    event.status = "COMPLETED";
    event.salesforceTaskId = salesforceTaskId;
    event.error = null;
    const contact = campaign.contacts.find((item) => item.salesforceContactId === event.salesforceContactId);
    if (contact) {
      contact.callStatus = "COMPLETED";
      contact.callAttemptedAt = event.occurredAt;
      contact.callResult = [event.disposition, event.notes, salesforceTaskId ? "Salesforce Task " + salesforceTaskId : ""]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 1000);
    }
    campaign.updatedAt = new Date().toISOString();
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: campaign.ownerSalesforceUserId,
      campaignId: campaign.id,
      action: "ORUM_CALL_DISPOSITION_RECEIVED",
      createdAt: new Date().toISOString(),
      metadata: {
        eventKey,
        contactId: event.salesforceContactId,
        disposition: event.disposition,
        durationSeconds: event.durationSeconds,
        salesforceTaskId,
      },
    });
    await writeStore(store);
    return campaign;
  });
}

export async function failLocalOrumCallEvent(
  campaignId: string,
  eventKey: string,
  error: string,
): Promise<void> {
  await serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find((item) => item.id === campaignId && item.channel === "CALL");
    const event = campaign?.orumCallEvents?.find((item) => item.eventKey === eventKey);
    if (!campaign || !event) return;
    event.status = "FAILED";
    event.error = error.slice(0, 1000);
    const contact = campaign.contacts.find((item) => item.salesforceContactId === event.salesforceContactId);
    if (contact) {
      // A call-disposition event means the dialing attempt has already occurred.
      // Keep it out of future Orum exports even when Salesforce Task logging needs retry.
      contact.callStatus = "COMPLETED";
      contact.callAttemptedAt = event.occurredAt;
      contact.callResult = (event.disposition + " · Salesforce Task logging failed: " + error).slice(0, 1000);
    }
    campaign.updatedAt = new Date().toISOString();
    await writeStore(store);
  });
}

export async function getLocalCampaign(
  campaignId: string,
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns.find(
      (campaign) => campaign.id === campaignId && belongsToUser(campaign, salesforceOrgId, ownerScope),
    ) ?? null;
  });
}

export async function claimLocalCampaignSync(
  campaignId: string,
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
): Promise<{ campaign: LocalCampaign | null; conflict: boolean }> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find(
      (item) => item.id === campaignId && belongsToUser(item, salesforceOrgId, ownerScope),
    );
    if (!campaign) return { campaign: null, conflict: false };

    const staleBefore = Date.now() - 10 * 60 * 1000;
    const syncStartedAt = campaign.syncStartedAt ? Date.parse(campaign.syncStartedAt) : 0;
    if (campaign.salesforceSyncStatus === "IN_PROGRESS" && syncStartedAt > staleBefore) {
      return { campaign: null, conflict: true };
    }

    const now = new Date().toISOString();
    campaign.salesforceSyncStatus = "IN_PROGRESS";
    campaign.salesforceSyncError = null;
    campaign.syncStartedAt = now;
    campaign.updatedAt = now;
    await writeStore(store);
    return { campaign, conflict: false };
  });
}

export async function claimLocalCampaignEmailSend(
  campaignId: string,
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
): Promise<{ campaign: LocalCampaign | null; conflict: boolean }> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find(
      (item) => item.id === campaignId && belongsToUser(item, salesforceOrgId, ownerScope),
    );
    if (!campaign) return { campaign: null, conflict: false };

    if (campaign.emailCadence?.status === "RUNNING") {
      return { campaign: null, conflict: true };
    }
    const previousStart = campaign.emailSendStartedAt ? Date.parse(campaign.emailSendStartedAt) : 0;
    if (campaign.emailSendStatus === "IN_PROGRESS" && previousStart > Date.now() - 15 * 60 * 1000) {
      return { campaign: null, conflict: true };
    }

    const now = new Date().toISOString();
    campaign.emailSendStatus = "IN_PROGRESS";
    campaign.emailSendStartedAt = now;
    campaign.updatedAt = now;
    await writeStore(store);
    return { campaign, conflict: false };
  });
}

export async function updateLocalCampaign(
  campaignId: string,
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
  update: (campaign: LocalCampaign) => LocalCampaign,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    const index = store.campaigns.findIndex(
      (campaign) => campaign.id === campaignId && belongsToUser(campaign, salesforceOrgId, ownerScope),
    );
    if (index < 0) return null;

    const updated = update(store.campaigns[index]);
    updated.updatedAt = new Date().toISOString();
    store.campaigns[index] = updated;
    await writeStore(store);
    return updated;
  });
}

export async function deleteLocalCampaign(
  campaignId: string,
  salesforceOrgId: string | null,
  ownerScope: CampaignOwnerScope,
  deletedBySalesforceUserId: string,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    const index = store.campaigns.findIndex(
      (campaign) => campaign.id === campaignId && belongsToUser(campaign, salesforceOrgId, ownerScope),
    );
    if (index < 0) return null;

    const [deleted] = store.campaigns.splice(index, 1);
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: deleted.ownerSalesforceUserId,
      campaignId: deleted.id,
      action: "CAMPAIGN_DELETED",
      createdAt: new Date().toISOString(),
      metadata: {
        name: deleted.name,
        salesforceCampaignId: deleted.salesforceCampaignId,
        deletedBySalesforceUserId,
      },
    });
    await writeStore(store);
    return deleted;
  });
}

export async function recordLocalCampaignStatusAudit(
  campaign: LocalCampaign,
  actorSalesforceUserId: string,
  previousStatus: string | null,
  nextStatus: string,
  endDate: string | null,
): Promise<void> {
  await serialize(async () => {
    const store = await readStore();
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: campaign.ownerSalesforceUserId,
      campaignId: campaign.id,
      action: "CAMPAIGN_STATUS_CHANGED",
      createdAt: new Date().toISOString(),
      metadata: { actorSalesforceUserId, previousStatus, nextStatus, endDate },
    });
    await writeStore(store);
  });
}

export async function recordLocalCampaignSyncAudit(
  campaign: LocalCampaign,
  metadata: Record<string, unknown>,
): Promise<void> {
  await serialize(async () => {
    const store = await readStore();
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: campaign.ownerSalesforceUserId,
      campaignId: campaign.id,
      action: "CAMPAIGN_SALESFORCE_SYNC",
      createdAt: new Date().toISOString(),
      metadata,
    });
    await writeStore(store);
  });
}


/** Returns due schedules for the in-process Node.js cadence worker. */
export async function listDueLocalCampaigns(nowIso: string): Promise<LocalCampaign[]> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns.filter((campaign) => {
      const cadence = campaign.emailCadence;
      return (campaign.channel ?? "EMAIL") === "EMAIL"
        && campaign.emailSendStatus !== "IN_PROGRESS"
        && cadence?.status === "ACTIVE"
        && Boolean(cadence.nextRunAt)
        && Date.parse(cadence.nextRunAt as string) <= Date.parse(nowIso);
    });
  });
}

/** Atomically claims one due cadence so overlapping timer ticks cannot send it twice. */
export async function claimDueLocalCampaignCadence(
  campaignId: string,
  nowIso: string,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find((item) => item.id === campaignId);
    const cadence = campaign?.emailCadence;
    if (!campaign || campaign.emailSendStatus === "IN_PROGRESS" || !cadence
      || cadence.status !== "ACTIVE" || !cadence.nextRunAt
      || Date.parse(cadence.nextRunAt) > Date.parse(nowIso)) return null;

    campaign.emailCadence = {
      ...cadence,
      status: "RUNNING",
      lastRunStartedAt: nowIso,
      lastRunError: null,
      updatedAt: nowIso,
    };
    campaign.updatedAt = nowIso;
    store.auditEvents.push({
      id: randomUUID(),
      ownerSalesforceUserId: campaign.ownerSalesforceUserId,
      campaignId: campaign.id,
      action: "CAMPAIGN_CADENCE_RUN_STARTED",
      createdAt: nowIso,
      metadata: { cadenceId: cadence.id, runNumber: cadence.runCount + 1 },
    });
    await writeStore(store);
    return campaign;
  });
}
