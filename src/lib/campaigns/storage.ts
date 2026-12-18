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
  salesforceCreateAttemptedAt: string | null;
  salesforceSyncError: string | null;
  salesforceSyncedAt: string | null;
  syncStartedAt: string | null;
  emailSendStatus: "NOT_STARTED" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED";
  emailSendStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
  contacts: LocalCampaignContact[];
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
      campaign.channel ??= "EMAIL";
      campaign.emailSendStatus ??= "NOT_STARTED";
      campaign.emailSendStartedAt ??= null;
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

function belongsToUser(campaign: LocalCampaign, salesforceOrgId: string | null, salesforceUserId: string) {
  return campaign.ownerSalesforceUserId === salesforceUserId
    && campaign.ownerSalesforceOrgId === salesforceOrgId;
}

export async function listLocalCampaigns(
  salesforceOrgId: string | null,
  salesforceUserId: string,
): Promise<LocalCampaign[]> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns
      .filter((campaign) => belongsToUser(campaign, salesforceOrgId, salesforceUserId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

export async function createLocalCampaign(input: Omit<LocalCampaign, "id" | "createdAt" | "updatedAt">): Promise<LocalCampaign> {
  return serialize(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const campaign: LocalCampaign = {
      ...input,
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

export async function getLocalCampaign(
  campaignId: string,
  salesforceOrgId: string | null,
  salesforceUserId: string,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    return store.campaigns.find(
      (campaign) => campaign.id === campaignId && belongsToUser(campaign, salesforceOrgId, salesforceUserId),
    ) ?? null;
  });
}

export async function claimLocalCampaignSync(
  campaignId: string,
  salesforceOrgId: string | null,
  salesforceUserId: string,
): Promise<{ campaign: LocalCampaign | null; conflict: boolean }> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find(
      (item) => item.id === campaignId && belongsToUser(item, salesforceOrgId, salesforceUserId),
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
  salesforceUserId: string,
): Promise<{ campaign: LocalCampaign | null; conflict: boolean }> {
  return serialize(async () => {
    const store = await readStore();
    const campaign = store.campaigns.find(
      (item) => item.id === campaignId && belongsToUser(item, salesforceOrgId, salesforceUserId),
    );
    if (!campaign) return { campaign: null, conflict: false };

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
  salesforceUserId: string,
  update: (campaign: LocalCampaign) => LocalCampaign,
): Promise<LocalCampaign | null> {
  return serialize(async () => {
    const store = await readStore();
    const index = store.campaigns.findIndex(
      (campaign) => campaign.id === campaignId && belongsToUser(campaign, salesforceOrgId, salesforceUserId),
    );
    if (index < 0) return null;

    const updated = update(store.campaigns[index]);
    updated.updatedAt = new Date().toISOString();
    store.campaigns[index] = updated;
    await writeStore(store);
    return updated;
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
