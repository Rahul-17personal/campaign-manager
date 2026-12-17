import { describe, expect, it, vi } from "vitest";
import { getAudienceMetricsJob, startAudienceMetricsJob } from "../audience-metrics";

describe("full-audience Salesforce engagement metrics", () => {
  it("counts unique engaged Contacts across task and EmailMessage activity", async () => {
    const client = {
      query: vi.fn().mockResolvedValue({
        records: [{ Id: "c1" }, { Id: "c2" }, { Id: "c3" }],
        totalSize: 3,
        done: true,
      }),
      queryAggregate: vi.fn((soql: string) => {
        if (soql.includes("TaskSubtype = 'Email'")) {
          return Promise.resolve({ records: [{ WhoId: "c1" }], totalSize: 1, done: true });
        }
        if (soql.includes("TaskSubtype = 'Call'")) {
          return Promise.resolve({ records: [{ WhoId: "c1" }], totalSize: 1, done: true });
        }
        if (soql.includes("TaskSubtype = null")) {
          return Promise.resolve({ records: [], totalSize: 0, done: true });
        }
        if (soql.includes("EmailMessageRelation")) {
          return Promise.resolve({ records: [{ RelationId: "c2" }], totalSize: 1, done: true });
        }
        throw new Error(`Unexpected aggregate query: ${soql}`);
      }),
      queryMore: vi.fn(),
    };

    const jobId = startAudienceMetricsJob({
      userId: "user-1",
      client: client as never,
      contactSoql: "SELECT Id FROM Contact ORDER BY Name",
      lookbackDays: 90,
      totalContacts: 3,
    });

    let job = getAudienceMetricsJob(jobId, "user-1");
    for (let attempt = 0; attempt < 50 && job?.status !== "completed" && job?.status !== "failed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      job = getAudienceMetricsJob(jobId, "user-1");
    }

    expect(job?.status, job?.error ?? "metrics job did not complete").toBe("completed");
    expect(job?.processedContacts).toBe(3);
    expect(job?.summary).toEqual({
      totalContacts: 3,
      engaged: 2,
      notEngaged: 1,
      emailEngaged: 2,
      callEngaged: 1,
      taskEngaged: 0,
    });
  });

  it("returns per-Account total, engaged, and not-engaged counts for the Account selection step", async () => {
    const client = {
      query: vi.fn().mockResolvedValue({
        records: [
          { Id: "c1", AccountId: "a1" },
          { Id: "c2", AccountId: "a1" },
          { Id: "c3", AccountId: "a2" },
        ],
        totalSize: 3,
        done: true,
      }),
      queryAggregate: vi.fn((soql: string) => {
        if (soql.includes("TaskSubtype = 'Email'")) {
          return Promise.resolve({ records: [{ WhoId: "c1" }], totalSize: 1, done: true });
        }
        if (soql.includes("TaskSubtype = 'Call'")) {
          return Promise.resolve({ records: [{ WhoId: "c2" }], totalSize: 1, done: true });
        }
        if (soql.includes("TaskSubtype = null")) {
          return Promise.resolve({ records: [], totalSize: 0, done: true });
        }
        if (soql.includes("EmailMessageRelation")) {
          return Promise.resolve({ records: [{ RelationId: "c3" }], totalSize: 1, done: true });
        }
        throw new Error(`Unexpected aggregate query: ${soql}`);
      }),
      queryMore: vi.fn(),
    };

    const jobId = startAudienceMetricsJob({
      userId: "user-account-overview",
      client: client as never,
      contactSoql: "SELECT Id, AccountId FROM Contact WHERE AccountId IN ('a1','a2') ORDER BY Id",
      lookbackDays: 90,
      totalContacts: 3,
      includeAccountBreakdown: true,
    });

    let job = getAudienceMetricsJob(jobId, "user-account-overview");
    for (let attempt = 0; attempt < 50 && job?.status !== "completed" && job?.status !== "failed"; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 2));
      job = getAudienceMetricsJob(jobId, "user-account-overview");
    }

    expect(job?.status, job?.error ?? "Account overview metrics did not complete").toBe("completed");
    expect(job?.summary?.byAccount).toEqual({
      a1: { totalContacts: 2, engagedContacts: 2, notEngagedContacts: 0 },
      a2: { totalContacts: 1, engagedContacts: 1, notEngagedContacts: 0 },
    });
    expect(job?.summary?.engaged).toBe(3);
    expect(job?.summary?.notEngaged).toBe(0);
  });

  it("does not expose a metrics job to another Salesforce user", () => {
    const client = {
      query: vi.fn().mockResolvedValue({ records: [], totalSize: 0, done: true }),
      queryAggregate: vi.fn().mockResolvedValue({ records: [], totalSize: 0, done: true }),
      queryMore: vi.fn(),
    };
    const jobId = startAudienceMetricsJob({
      userId: "owner-user",
      client: client as never,
      contactSoql: "SELECT Id FROM Contact",
      lookbackDays: 90,
      totalContacts: 0,
    });

    expect(getAudienceMetricsJob(jobId, "other-user")).toBeNull();
  });
});
