import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import type { SalesforceAppUser } from "@/lib/auth/user-store";

export type MicrosoftMailbox = {
  salesforceOrgId: string | null;
  salesforceUserId: string;
  microsoftUserId: string;
  displayName: string;
  email: string;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string;
  expiresAt: string;
  connectedAt: string;
  scopes: string[];
};

type MailboxStore = { version: 1; mailboxes: MicrosoftMailbox[] };

function dataDirectory() {
  return path.resolve(process.env.CAMPAIGN_DATA_DIR || path.join(process.cwd(), ".local-data"));
}
function dataFile() {
  return path.join(dataDirectory(), "microsoft-mailboxes.json");
}

let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

async function readStore(): Promise<MailboxStore> {
  await mkdir(dataDirectory(), { recursive: true });
  try {
    const raw = await readFile(dataFile(), "utf8");
    const data = JSON.parse(raw) as Partial<MailboxStore>;
    if (data.version !== 1 || !Array.isArray(data.mailboxes)) {
      throw new Error("Local Microsoft mailbox store has an invalid format.");
    }
    return data as MailboxStore;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, mailboxes: [] };
    throw error;
  }
}

async function writeStore(store: MailboxStore) {
  await mkdir(dataDirectory(), { recursive: true });
  const temporary = path.join(dataDirectory(), "microsoft-mailboxes." + process.pid + "." + randomUUID() + ".tmp");
  await writeFile(temporary, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temporary, dataFile());
}

function ownerMatches(mailbox: MicrosoftMailbox, user: SalesforceAppUser) {
  return mailbox.salesforceUserId === user.salesforceUserId
    && mailbox.salesforceOrgId === user.salesforceOrgId;
}

export async function saveMicrosoftMailbox(
  user: SalesforceAppUser,
  input: {
    microsoftUserId: string;
    displayName: string;
    email: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    scopes: string[];
  },
) {
  return serialize(async () => {
    const store = await readStore();
    const now = new Date();
    const record: MicrosoftMailbox = {
      salesforceOrgId: user.salesforceOrgId,
      salesforceUserId: user.salesforceUserId,
      microsoftUserId: input.microsoftUserId,
      displayName: input.displayName,
      email: input.email,
      accessTokenEncrypted: encryptSecret(input.accessToken),
      refreshTokenEncrypted: encryptSecret(input.refreshToken),
      expiresAt: new Date(now.getTime() + Math.max(60, input.expiresIn - 120) * 1000).toISOString(),
      connectedAt: now.toISOString(),
      scopes: input.scopes,
    };
    const index = store.mailboxes.findIndex((mailbox) => ownerMatches(mailbox, user));
    if (index >= 0) store.mailboxes[index] = record;
    else store.mailboxes.push(record);
    await writeStore(store);
    return {
      email: record.email,
      displayName: record.displayName,
      connectedAt: record.connectedAt,
      scopes: record.scopes,
    };
  });
}

export async function getMicrosoftMailbox(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    const mailbox = store.mailboxes.find((item) => ownerMatches(item, user));
    if (!mailbox) return null;
    return {
      email: mailbox.email,
      displayName: mailbox.displayName,
      connectedAt: mailbox.connectedAt,
      scopes: mailbox.scopes,
    };
  });
}

export async function getMicrosoftMailboxTokens(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    const mailbox = store.mailboxes.find((item) => ownerMatches(item, user));
    if (!mailbox) return null;
    return {
      mailbox,
      accessToken: decryptSecret(mailbox.accessTokenEncrypted),
      refreshToken: decryptSecret(mailbox.refreshTokenEncrypted),
    };
  });
}

export async function updateMicrosoftMailboxTokens(
  user: SalesforceAppUser,
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
) {
  return serialize(async () => {
    const store = await readStore();
    const mailbox = store.mailboxes.find((item) => ownerMatches(item, user));
    if (!mailbox) throw new Error("Connect your Microsoft 365 mailbox before sending email.");
    mailbox.accessTokenEncrypted = encryptSecret(accessToken);
    mailbox.refreshTokenEncrypted = encryptSecret(refreshToken);
    mailbox.expiresAt = new Date(Date.now() + Math.max(60, expiresIn - 120) * 1000).toISOString();
    await writeStore(store);
  });
}

export async function removeMicrosoftMailbox(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    store.mailboxes = store.mailboxes.filter((item) => !ownerMatches(item, user));
    await writeStore(store);
  });
}
