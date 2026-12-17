import { randomUUID } from "node:crypto";
import type { SfRecord, SalesforceQueryResponse, SalesforceClient } from "@/lib/salesforce/client";

type SearchCursor<T extends SfRecord> = {
  userId: string;
  buffer: T[];
  index: number;
  nextRecordsUrl?: string;
  totalSize: number;
  done: boolean;
  expiresAt: number;
  pageSize: number;
  scope: string;
};

type CursorGlobal = typeof globalThis & {
  __campaignManagerContactCursors?: Map<string, SearchCursor<SfRecord>>;
};

const cursorGlobal = globalThis as CursorGlobal;
const cursors = cursorGlobal.__campaignManagerContactCursors ?? new Map<string, SearchCursor<SfRecord>>();
cursorGlobal.__campaignManagerContactCursors = cursors;

const CURSOR_TTL_MS = 12 * 60 * 1000;
const PAGE_SIZE = 100;

export type ContactSearchPage<T extends SfRecord> = {
  records: T[];
  totalSize: number;
  nextCursor: string | null;
};

function cleanupExpired() {
  const now = Date.now();
  for (const [id, entry] of cursors) {
    if (entry.expiresAt <= now) cursors.delete(id);
  }
}

async function takePage<T extends SfRecord>(
  client: SalesforceClient,
  cursorId: string,
  userId: string,
  scope = "contacts",
): Promise<ContactSearchPage<T>> {
  cleanupExpired();
  const entry = cursors.get(cursorId);
  if (!entry || entry.expiresAt <= Date.now()) {
    cursors.delete(cursorId);
    throw new Error("SEARCH_CURSOR_EXPIRED");
  }
  if (entry.userId !== userId) throw new Error("SEARCH_CURSOR_FORBIDDEN");
  if (entry.scope !== scope) throw new Error("SEARCH_CURSOR_SCOPE_MISMATCH");

  const output: T[] = [];
  while (output.length < entry.pageSize) {
    if (entry.index < entry.buffer.length) {
      output.push(entry.buffer[entry.index++] as T);
      continue;
    }

    if (!entry.nextRecordsUrl || entry.done) break;

    const next = await client.queryMore<T>(entry.nextRecordsUrl);
    entry.buffer = next.records;
    entry.index = 0;
    entry.nextRecordsUrl = next.nextRecordsUrl;
    entry.done = next.done;
    entry.expiresAt = Date.now() + CURSOR_TTL_MS;
  }

  const hasMore = entry.index < entry.buffer.length || Boolean(entry.nextRecordsUrl && !entry.done);
  if (!hasMore) cursors.delete(cursorId);

  return {
    records: output,
    totalSize: entry.totalSize,
    nextCursor: hasMore ? cursorId : null,
  };
}

export async function createContactSearchCursor<T extends SfRecord>(
  userId: string,
  firstPage: SalesforceQueryResponse<T>,
  client: SalesforceClient,
  pageSize = PAGE_SIZE,
  scope = "contacts",
): Promise<ContactSearchPage<T>> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 2000) {
    throw new Error("Invalid Salesforce cursor page size.");
  }
  cleanupExpired();
  const cursorId = randomUUID();
  cursors.set(cursorId, {
    userId,
    buffer: firstPage.records as SfRecord[],
    index: 0,
    nextRecordsUrl: firstPage.nextRecordsUrl,
    totalSize: firstPage.totalSize,
    done: firstPage.done,
    expiresAt: Date.now() + CURSOR_TTL_MS,
    pageSize,
    scope,
  });
  return takePage<T>(client, cursorId, userId, scope);
}

export async function readContactSearchCursor<T extends SfRecord>(
  cursorId: string,
  userId: string,
  client: SalesforceClient,
  scope = "contacts",
): Promise<ContactSearchPage<T>> {
  const entry = cursors.get(cursorId);
  if (entry && entry.scope !== scope) throw new Error("SEARCH_CURSOR_SCOPE_MISMATCH");
  return takePage<T>(client, cursorId, userId, scope);
}
