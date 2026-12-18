import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import type { SalesforceAppUser } from "@/lib/auth/user-store";

export type PowerAutomateConnection = {
  salesforceOrgId: string | null;
  salesforceUserId: string;
  flowUrlEncrypted: string;
  sharedSecretEncrypted: string;
  senderEmail: string;
  displayName: string;
  connectedAt: string;
  lastVerifiedAt: string;
};

type ConnectionStore = { version: 1; connections: PowerAutomateConnection[] };

function dataDirectory() {
  return path.resolve(process.env.CAMPAIGN_DATA_DIR || path.join(process.cwd(), ".local-data"));
}
function dataFile() {
  return path.join(dataDirectory(), "power-automate-connections.json");
}

let queue: Promise<unknown> = Promise.resolve();
function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work, work);
  queue = result.then(() => undefined, () => undefined);
  return result;
}

async function readStore(): Promise<ConnectionStore> {
  await mkdir(dataDirectory(), { recursive: true });
  try {
    const raw = await readFile(dataFile(), "utf8");
    const parsed = JSON.parse(raw) as Partial<ConnectionStore>;
    if (parsed.version !== 1 || !Array.isArray(parsed.connections)) {
      throw new Error("Local Power Automate connection store has an invalid format.");
    }
    return parsed as ConnectionStore;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, connections: [] };
    throw error;
  }
}

async function writeStore(store: ConnectionStore) {
  await mkdir(dataDirectory(), { recursive: true });
  const temporary = path.join(dataDirectory(), "power-automate." + process.pid + "." + randomUUID() + ".tmp");
  await writeFile(temporary, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  await rename(temporary, dataFile());
}

function ownerMatches(connection: PowerAutomateConnection, user: SalesforceAppUser) {
  return connection.salesforceUserId === user.salesforceUserId
    && connection.salesforceOrgId === user.salesforceOrgId;
}

export async function savePowerAutomateConnection(
  user: SalesforceAppUser,
  input: { flowUrl: string; sharedSecret: string; senderEmail: string; displayName: string },
) {
  return serialize(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const record: PowerAutomateConnection = {
      salesforceOrgId: user.salesforceOrgId,
      salesforceUserId: user.salesforceUserId,
      flowUrlEncrypted: encryptSecret(input.flowUrl),
      sharedSecretEncrypted: encryptSecret(input.sharedSecret),
      senderEmail: input.senderEmail,
      displayName: input.displayName,
      connectedAt: now,
      lastVerifiedAt: now,
    };
    const index = store.connections.findIndex((item) => ownerMatches(item, user));
    if (index >= 0) store.connections[index] = record;
    else store.connections.push(record);
    await writeStore(store);
    return {
      connected: true,
      senderEmail: record.senderEmail,
      displayName: record.displayName,
      connectedAt: record.connectedAt,
      lastVerifiedAt: record.lastVerifiedAt,
    };
  });
}

export async function getPowerAutomateConnection(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    const connection = store.connections.find((item) => ownerMatches(item, user));
    if (!connection) return null;
    return {
      connected: true,
      senderEmail: connection.senderEmail,
      displayName: connection.displayName,
      connectedAt: connection.connectedAt,
      lastVerifiedAt: connection.lastVerifiedAt,
    };
  });
}

export async function getPowerAutomateCredentials(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    const connection = store.connections.find((item) => ownerMatches(item, user));
    if (!connection) return null;
    return {
      connection: {
        senderEmail: connection.senderEmail,
        displayName: connection.displayName,
        connectedAt: connection.connectedAt,
        lastVerifiedAt: connection.lastVerifiedAt,
      },
      flowUrl: decryptSecret(connection.flowUrlEncrypted),
      sharedSecret: decryptSecret(connection.sharedSecretEncrypted),
    };
  });
}

export async function removePowerAutomateConnection(user: SalesforceAppUser) {
  return serialize(async () => {
    const store = await readStore();
    store.connections = store.connections.filter((item) => !ownerMatches(item, user));
    await writeStore(store);
  });
}
