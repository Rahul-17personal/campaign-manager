import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type OrumCallDisposition = {
  eventKey: string;
  campaignManagerCampaignId: string;
  salesforceContactId: string;
  salesforceAccountId: string | null;
  salesforceCampaignId: string | null;
  contactName: string | null;
  mobilePhone: string | null;
  occurredAt: string;
  disposition: string;
  durationSeconds: number | null;
  notes: string | null;
  objections: string | null;
  recordingUrl: string | null;
  transcript: string | null;
  userEmail: string | null;
  direction: string | null;
};

export function verifyOrumWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  signingKey: string,
  now = Date.now(),
  toleranceMs = 5 * 60 * 1000,
): boolean {
  if (!signatureHeader || !signingKey.trim()) return false;
  const components = new Map(
    signatureHeader.split(",").map((part) => {
      const separator = part.indexOf("=");
      return separator < 0
        ? [part.trim(), ""]
        : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    }),
  );
  const timestamp = components.get("t");
  const signature = components.get("s");
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false;

  const parsedTimestamp = Number(timestamp);
  if (!Number.isFinite(parsedTimestamp)) return false;
  // Orum's example treats its timestamp as milliseconds. Accept Unix seconds too
  // for forward compatibility, while signing the original timestamp string.
  const timestampMs = parsedTimestamp < 1_000_000_000_000 ? parsedTimestamp * 1000 : parsedTimestamp;
  if (Math.abs(now - timestampMs) > toleranceMs) return false;

  const expected = createHmac("sha256", signingKey)
    .update(timestamp + "." + rawBody, "utf8")
    .digest("base64");
  const suppliedBytes = Buffer.from(signature, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return suppliedBytes.length === expectedBytes.length
    && timingSafeEqual(suppliedBytes, expectedBytes);
}

function normalizeKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findValue(
  source: unknown,
  keys: string[],
  depth = 0,
): unknown {
  if (!source || typeof source !== "object" || depth > 6) return undefined;
  const wanted = new Set(keys.map(normalizeKey));
  const record = source as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (wanted.has(normalizeKey(key)) && value !== null && value !== undefined && value !== "") {
      return value;
    }
  }
  for (const value of Object.values(record)) {
    const found = findValue(value, keys, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function text(value: unknown, maxLength = 4000): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : null;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value).slice(0, maxLength);
  return null;
}

function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === "string") {
    const match = value.match(/[0-9]+(?:\.[0-9]+)?/);
    if (match) {
      const parsed = Number(match[0]);
      return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
    }
  }
  return null;
}

function date(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const timestamp = value < 1_000_000_000_000 ? value * 1000 : value;
    const result = new Date(timestamp);
    return Number.isNaN(result.getTime()) ? null : result.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const result = new Date(value);
    return Number.isNaN(result.getTime()) ? null : result.toISOString();
  }
  return null;
}

export function parseOrumCallDisposition(rawBody: string): OrumCallDisposition | null {
  let envelope: unknown;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    throw new Error("Orum webhook body is not valid JSON.");
  }
  if (!envelope || typeof envelope !== "object") throw new Error("Orum webhook body must be a JSON object.");

  const event = text(findValue(envelope, ["event"]), 100);
  if (event !== "call-disposition-added") return null;

  const campaignId = text(findValue(envelope, [
    "CampaignManagerCampaignId",
    "Campaign Manager Campaign ID",
    "CM Campaign ID",
  ]), 80);
  const contactId = text(findValue(envelope, [
    "SalesforceContactId",
    "Salesforce Contact ID",
    "Contact Salesforce ID",
  ]), 18);
  if (!campaignId || !/^[0-9a-f-]{36}$/i.test(campaignId)) {
    throw new Error("Orum payload is missing CampaignManagerCampaignId. Import the Campaign Manager CSV without deleting its custom ID columns.");
  }
  if (!contactId || !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(contactId)) {
    throw new Error("Orum payload is missing a valid SalesforceContactId. Import the Campaign Manager CSV without deleting its custom ID columns.");
  }

  const occurredAt = date(findValue(envelope, ["datetime", "call datetime", "call date", "timestamp", "occurredAt"]))
    ?? new Date().toISOString();
  const disposition = text(findValue(envelope, ["disposition", "call disposition", "call result", "result"]), 255)
    ?? "Disposition not provided";
  const durationSeconds = number(findValue(envelope, ["call duration", "duration seconds", "call duration seconds", "duration"]));
  const notes = text(findValue(envelope, ["notes", "call notes"]), 4000);
  const objections = text(findValue(envelope, ["objections", "objection"]), 2000);
  const recordingUrl = text(findValue(envelope, ["recording URL", "recording url", "recording link"]), 2000);
  const transcript = text(findValue(envelope, ["call transcript", "transcript"]), 12000);
  const userEmail = text(findValue(envelope, ["user email address", "user email", "rep email"]), 320);
  const direction = text(findValue(envelope, ["inbound or outbound call", "call direction", "direction"]), 40);

  const fields = {
    campaignId,
    contactId,
    occurredAt,
    disposition,
    durationSeconds,
    notes,
    objections,
    recordingUrl,
    transcript,
  };
  const eventKey = createHash("sha256").update(JSON.stringify(fields)).digest("hex");

  return {
    eventKey,
    campaignManagerCampaignId: campaignId,
    salesforceContactId: contactId,
    salesforceAccountId: text(findValue(envelope, ["SalesforceAccountId", "Salesforce Account ID"]), 18),
    salesforceCampaignId: text(findValue(envelope, ["SalesforceCampaignId", "Salesforce Campaign ID"]), 18),
    contactName: text(findValue(envelope, ["prospect name", "contact name", "name"]), 255),
    mobilePhone: text(findValue(envelope, ["prospect phone number", "mobile phone", "mobile", "phone"]), 80),
    occurredAt,
    disposition,
    durationSeconds,
    notes,
    objections,
    recordingUrl,
    transcript,
    userEmail,
    direction,
  };
}

export function buildOrumTaskDescription(input: {
  campaignName: string;
  disposition: string;
  durationSeconds: number | null;
  occurredAt: string;
  direction: string | null;
  notes: string | null;
  objections: string | null;
  recordingUrl: string | null;
  transcript: string | null;
  eventKey: string;
}) {
  const sections = [
    "[Orum] Campaign: " + input.campaignName,
    "Disposition: " + input.disposition,
    "Call duration: " + (input.durationSeconds === null ? "Not provided" : input.durationSeconds + " seconds"),
    "Call time: " + input.occurredAt,
    input.direction ? "Direction: " + input.direction : "",
    input.notes ? "Notes: " + input.notes : "",
    input.objections ? "Objections: " + input.objections : "",
    input.recordingUrl ? "Recording: " + input.recordingUrl : "",
    input.transcript ? "Transcript: " + input.transcript : "",
    "Orum event key: " + input.eventKey,
  ];
  return sections.filter(Boolean).join("\n").slice(0, 32000);
}
