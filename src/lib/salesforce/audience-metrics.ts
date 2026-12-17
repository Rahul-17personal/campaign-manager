import { randomUUID } from "node:crypto";
import { soqlIn } from "@/lib/salesforce/field-map";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { createContactSearchCursor, readContactSearchCursor } from "@/lib/salesforce/contact-search-cursor";

type ContactRow = SfRecord & { AccountId?: string | null };
type TaskAggregateRow = Record<string, unknown> & { WhoId?: string; activityCount?: number };
type EmailRelationAggregateRow = Record<string, unknown> & { RelationId?: string; relationCount?: number };

export type AudienceMetricsSummary = {
  totalContacts: number;
  engaged: number;
  notEngaged: number;
  emailEngaged: number;
  callEngaged: number;
  taskEngaged: number;
};

export type AudienceMetricsJobSnapshot = {
  jobId: string;
  status: "queued" | "running" | "completed" | "failed";
  processedContacts: number;
  totalContacts: number;
  progressPercent: number;
  summary: AudienceMetricsSummary | null;
  error?: string;
};

type AudienceMetricsJob = AudienceMetricsJobSnapshot & {
  userId: string;
  createdAt: number;
};

type JobGlobal = typeof globalThis & {
  __campaignManagerAudienceMetricsJobs?: Map<string, AudienceMetricsJob>;
};

const globalJobs = globalThis as JobGlobal;
const jobs = globalJobs.__campaignManagerAudienceMetricsJobs ?? new Map<string, AudienceMetricsJob>();
globalJobs.__campaignManagerAudienceMetricsJobs = jobs;

// Aggregate GROUP BY queries cannot use queryMore. Keep each WhoId group set
// comfortably below Salesforce's 2,000-row aggregate response ceiling and URL limits.
const METRICS_CURSOR_PAGE_SIZE = 500;
const JOB_TTL_MS = 30 * 60 * 1000;

function cleanupJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
}

function sinceValues(lookbackDays: number) {
  const since = new Date(Date.now() - lookbackDays * 86_400_000);
  return {
    dateTime: since.toISOString(),
    date: since.toISOString().slice(0, 10),
  };
}

async function queryGroupedTaskContacts(
  client: SalesforceClient,
  contactIds: string[],
  since: string,
  subtypeFilter: string,
): Promise<string[]> {
  if (!contactIds.length) return [];
  const query = `SELECT WhoId, COUNT(Id) activityCount
    FROM Task
    WHERE WhoId IN ${soqlIn(contactIds)}
      AND CreatedDate >= ${since}
      AND ${subtypeFilter}
    GROUP BY WhoId`;
  const result = await client.queryAggregate<TaskAggregateRow>(query);
  return result.records.map((record) => String(record.WhoId ?? "")).filter(Boolean);
}

async function queryEmailMessageContacts(
  client: SalesforceClient,
  contactIds: string[],
  since: string,
): Promise<string[]> {
  if (!contactIds.length) return [];
  const query = `SELECT RelationId, COUNT(Id) relationCount
    FROM EmailMessageRelation
    WHERE RelationId IN ${soqlIn(contactIds)}
      AND EmailMessageId IN (
        SELECT Id FROM EmailMessage
        WHERE CreatedDate >= ${since}
      )
    GROUP BY RelationId`;
  const result = await client.queryAggregate<EmailRelationAggregateRow>(query);
  return result.records.map((record) => String(record.RelationId ?? "")).filter(Boolean);
}

async function processContactBatch(
  client: SalesforceClient,
  contactIds: string[],
  since: string,
  sets: {
    email: Set<string>;
    calls: Set<string>;
    tasks: Set<string>;
    engaged: Set<string>;
  },
) {
  if (!contactIds.length) return;
  const [emailTasks, callTasks, otherTasks, emailMessages] = await Promise.all([
    queryGroupedTaskContacts(client, contactIds, since, "TaskSubtype = 'Email'"),
    queryGroupedTaskContacts(client, contactIds, since, "TaskSubtype = 'Call'"),
    queryGroupedTaskContacts(client, contactIds, since, "(TaskSubtype = NULL OR TaskSubtype NOT IN ('Email', 'Call'))"),
    queryEmailMessageContacts(client, contactIds, since),
  ]);

  for (const id of emailTasks) sets.email.add(id);
  for (const id of emailMessages) sets.email.add(id);
  for (const id of callTasks) sets.calls.add(id);
  for (const id of otherTasks) sets.tasks.add(id);
  for (const id of [...emailTasks, ...emailMessages, ...callTasks, ...otherTasks]) sets.engaged.add(id);
}

function snapshot(job: AudienceMetricsJob): AudienceMetricsJobSnapshot {
  const { userId: _userId, createdAt: _createdAt, ...publicJob } = job;
  return publicJob;
}

export function getAudienceMetricsJob(jobId: string, userId: string): AudienceMetricsJobSnapshot | null {
  cleanupJobs();
  const job = jobs.get(jobId);
  if (!job || job.userId !== userId) return null;
  return snapshot(job);
}

export function startAudienceMetricsJob(args: {
  userId: string;
  client: SalesforceClient;
  contactSoql: string;
  lookbackDays: number;
  totalContacts: number;
}): string {
  cleanupJobs();
  const jobId = randomUUID();
  const job: AudienceMetricsJob = {
    jobId,
    userId: args.userId,
    status: "queued",
    processedContacts: 0,
    totalContacts: args.totalContacts,
    progressPercent: args.totalContacts === 0 ? 100 : 0,
    summary: null,
    createdAt: Date.now(),
  };
  jobs.set(jobId, job);

  void (async () => {
    try {
      job.status = "running";
      const firstPage = await args.client.query<ContactRow>(args.contactSoql);
      const cursorPage = await createContactSearchCursor(
        args.userId,
        firstPage,
        args.client,
        METRICS_CURSOR_PAGE_SIZE,
      );

      const { dateTime } = sinceValues(args.lookbackDays);
      const sets = {
        email: new Set<string>(),
        calls: new Set<string>(),
        tasks: new Set<string>(),
        engaged: new Set<string>(),
      };

      let page = cursorPage;
      while (true) {
        const ids = page.records.map((contact) => contact.Id);
        await processContactBatch(args.client, ids, dateTime, sets);
        job.processedContacts += page.records.length;
        job.progressPercent = job.totalContacts === 0
          ? 100
          : Math.min(99, Math.floor((job.processedContacts / job.totalContacts) * 100));

        if (!page.nextCursor) break;
        page = await readContactSearchCursor<ContactRow>(page.nextCursor, args.userId, args.client);
      }

      const engaged = Math.min(job.totalContacts, sets.engaged.size);
      job.summary = {
        totalContacts: job.totalContacts,
        engaged,
        notEngaged: Math.max(0, job.totalContacts - engaged),
        emailEngaged: sets.email.size,
        callEngaged: sets.calls.size,
        taskEngaged: sets.tasks.size,
      };
      job.processedContacts = job.totalContacts;
      job.progressPercent = 100;
      job.status = "completed";
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : "Unable to calculate full-audience engagement metrics.";
    }
  })();

  return jobId;
}
