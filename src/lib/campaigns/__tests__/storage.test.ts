import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  claimLocalCampaignSync,
  claimLocalOrumCallEvent,
  completeLocalOrumCallEvent,
  createLocalCampaign,
  deleteLocalCampaign,
  getLocalCampaign,
  listLocalCampaigns,
  updateLocalCampaign,
} from "../storage";

let directory = "";

function campaignInput(ownerSalesforceUserId = "005000000000001") {
  return {
    channel: "EMAIL" as const,
    ownerSalesforceOrgId: "00D000000000001",
    ownerSalesforceUserId,
    name: "Local test campaign",
    team: null,
    campaignType: null,
    regions: [],
    industries: ["Finance"],
    countries: ["India"],
    states: ["Delhi"],
    timeZones: ["India Standard Time"],
    hqRegions: ["India"],
    filters: { countries: ["India"] },
    salesforceFields: { Type: "Email", Status: "Planned", IsActive: true },
    lookbackDays: 90,
    status: "DRAFT" as const,
    salesforceSyncStatus: "PENDING" as const,
    salesforceCampaignId: null,
    salesforceCreateAttemptedAt: null,
    salesforceSyncError: null,
    salesforceSyncedAt: null,
    syncStartedAt: null,
    emailSendStatus: "NOT_STARTED" as const,
    emailSendStartedAt: null,
    contacts: [{
      salesforceContactId: "003000000000001",
      salesforceAccountId: "001000000000001",
      salesforceCampaignMemberId: null,
      accountName: "Example Account",
      accountIndustry: "Finance",
      email: "contact@example.test",
      phone: null,
      mobilePhone: null,
      firstName: "Test",
      lastName: "Contact",
      status: "SELECTED" as const,
      channel: "EMAIL" as const,
      emailEngaged: false,
      lastEmailActivityAt: null,
      callEngaged: false,
      lastCallActivityAt: null,
      taskEngaged: false,
      lastTaskActivityAt: null,
      failureReason: null,
      emailSendStatus: "NOT_SENT" as const,
      emailSentAt: null,
      emailSendError: null,
      callStatus: "NOT_STARTED" as const,
      callAttemptedAt: null,
      callResult: null,
    }],
  };
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), "campaign-manager-test-"));
  vi.stubEnv("CAMPAIGN_DATA_DIR", directory);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe("local campaign storage", () => {
  it("persists campaign snapshots in a local JSON file and scopes them to the Salesforce user", async () => {
    const created = await createLocalCampaign(campaignInput());
    const stored = JSON.parse(await readFile(path.join(directory, "campaigns.json"), "utf8"));

    expect(stored.version).toBe(1);
    expect(stored.campaigns).toHaveLength(1);
    expect(stored.campaigns[0].contacts[0].email).toBe("contact@example.test");

    const ownCampaigns = await listLocalCampaigns("00D000000000001", "005000000000001");
    const otherUserCampaigns = await listLocalCampaigns("00D000000000001", "005000000000002");

    expect(ownCampaigns.map((campaign) => campaign.id)).toEqual([created.id]);
    expect(otherUserCampaigns).toEqual([]);
  });

  it("applies Salesforce hierarchy and administrator scopes without crossing org boundaries", async () => {
    const own = await createLocalCampaign(campaignInput("005000000000001"));
    const subordinate = await createLocalCampaign(campaignInput("005000000000002"));
    const otherOrg = await createLocalCampaign({
      ...campaignInput("005000000000003"),
      ownerSalesforceOrgId: "00D000000000002",
    });

    const managerScope = { ownerSalesforceUserIds: ["005000000000001", "005000000000002"] };
    const managerCampaigns = await listLocalCampaigns("00D000000000001", managerScope);
    expect(new Set(managerCampaigns.map((campaign) => campaign.id))).toEqual(new Set([own.id, subordinate.id]));

    const adminCampaigns = await listLocalCampaigns("00D000000000001", {
      ownerSalesforceUserIds: ["005000000000001"],
      allOrg: true,
    });
    expect(new Set(adminCampaigns.map((campaign) => campaign.id))).toEqual(new Set([own.id, subordinate.id]));
    expect(await getLocalCampaign(otherOrg.id, "00D000000000001", {
      ownerSalesforceUserIds: ["005000000000001"],
      allOrg: true,
    })).toBeNull();
  });

  it("deletes only campaigns inside the supplied owner scope and writes a deletion audit event", async () => {
    const own = await createLocalCampaign(campaignInput("005000000000001"));
    const subordinate = await createLocalCampaign(campaignInput("005000000000002"));
    const managerScope = { ownerSalesforceUserIds: ["005000000000001", "005000000000002"] };

    const denied = await deleteLocalCampaign(
      subordinate.id,
      "00D000000000001",
      "005000000000003",
      "005000000000003",
    );
    expect(denied).toBeNull();

    const deleted = await deleteLocalCampaign(
      subordinate.id,
      "00D000000000001",
      managerScope,
      "005000000000001",
    );
    expect(deleted?.id).toBe(subordinate.id);

    const visible = await listLocalCampaigns("00D000000000001", managerScope);
    expect(visible.map((campaign) => campaign.id)).toEqual([own.id]);

    const stored = JSON.parse(await readFile(path.join(directory, "campaigns.json"), "utf8"));
    const deletionAudit = stored.auditEvents.find((event: { action: string; campaignId: string }) =>
      event.action === "CAMPAIGN_DELETED" && event.campaignId === subordinate.id,
    );
    expect(deletionAudit.metadata.deletedBySalesforceUserId).toBe("005000000000001");
  });

  it("allows only one concurrent Salesforce sync claim", async () => {
    const created = await createLocalCampaign(campaignInput());

    const [first, second] = await Promise.all([
      claimLocalCampaignSync(created.id, "00D000000000001", "005000000000001"),
      claimLocalCampaignSync(created.id, "00D000000000001", "005000000000001"),
    ]);

    expect([first, second].filter((result) => result.campaign !== null)).toHaveLength(1);
    expect([first, second].filter((result) => result.conflict)).toHaveLength(1);
  });

  it("processes Orum dispositions once and updates the Contact call outcome", async () => {
    const input = campaignInput();
    const created = await createLocalCampaign({
      ...input,
      channel: "CALL",
      contacts: input.contacts.map((contact) => ({
        ...contact,
        channel: "CALL" as const,
        mobilePhone: "+15550102222",
      })),
    });
    const event = {
      eventKey: "orum-event-001",
      salesforceContactId: "003000000000001",
      occurredAt: "2026-12-18T09:30:00.000Z",
      receivedAt: new Date().toISOString(),
      disposition: "Meeting Booked",
      durationSeconds: 86,
      notes: "Follow up next week.",
      objections: null,
      recordingUrl: "https://recording.example.test/1",
      transcript: null,
    };

    const firstClaim = await claimLocalOrumCallEvent(created.id, event);
    const secondClaim = await claimLocalOrumCallEvent(created.id, event);
    expect(firstClaim.state).toBe("CLAIMED");
    expect(secondClaim.state).toBe("BUSY");

    const completed = await completeLocalOrumCallEvent(created.id, event.eventKey, "00T000000000001");
    expect(completed?.contacts[0].callStatus).toBe("COMPLETED");
    expect(completed?.contacts[0].callAttemptedAt).toBe(event.occurredAt);
    expect(completed?.contacts[0].callResult).toContain("Meeting Booked");

    const duplicateClaim = await claimLocalOrumCallEvent(created.id, event);
    expect(duplicateClaim.state).toBe("DUPLICATE");
    expect((await listLocalCampaigns("00D000000000001", "005000000000001"))[0].orumCallEvents).toHaveLength(1);
  });

  it("updates sync state and campaign member IDs without a database", async () => {
    const created = await createLocalCampaign(campaignInput());
    const updated = await updateLocalCampaign(
      created.id,
      "00D000000000001",
      "005000000000001",
      (campaign) => ({
        ...campaign,
        salesforceCampaignId: "701000000000001",
        salesforceSyncStatus: "COMPLETED",
        status: "READY",
        contacts: campaign.contacts.map((contact) => ({
          ...contact,
          status: "SYNCED_TO_SALESFORCE",
          salesforceCampaignMemberId: "00v000000000001",
        })),
      }),
    );

    expect(updated?.salesforceCampaignId).toBe("701000000000001");
    expect(updated?.contacts[0].salesforceCampaignMemberId).toBe("00v000000000001");
    expect((await listLocalCampaigns("00D000000000001", "005000000000001"))[0].salesforceSyncStatus).toBe("COMPLETED");
  });
});
