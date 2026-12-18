import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseOrumCallDisposition, verifyOrumWebhookSignature } from "@/lib/orum/webhook";

function signedHeader(rawBody: string, key: string, timestamp = Date.now()) {
  const value = String(timestamp) + "." + rawBody;
  const signature = createHmac("sha256", key).update(value, "utf8").digest("base64");
  return "t=" + timestamp + ",s=" + signature;
}

describe("Orum webhook authentication", () => {
  it("accepts a valid HMAC-SHA256 signature within five minutes", () => {
    const body = JSON.stringify({ event: "call-disposition-added", payload: {} });
    const key = "local-test-signing-key-for-orum";
    expect(verifyOrumWebhookSignature(body, signedHeader(body, key), key)).toBe(true);
  });

  it("rejects a modified body", () => {
    const key = "local-test-signing-key-for-orum";
    const signedBody = JSON.stringify({ event: "call-disposition-added" });
    const changedBody = JSON.stringify({ event: "call-disposition-added", test: true });
    expect(verifyOrumWebhookSignature(changedBody, signedHeader(signedBody, key), key)).toBe(false);
  });

  it("rejects invalid and stale signatures", () => {
    const body = JSON.stringify({ event: "call-disposition-added" });
    const key = "local-test-signing-key-for-orum";
    const staleTimestamp = Date.now() - 6 * 60 * 1000;
    expect(verifyOrumWebhookSignature(body, "t=" + staleTimestamp + ",s=invalid", key)).toBe(false);
    expect(verifyOrumWebhookSignature(body, "t=" + Date.now() + ",s=invalid", key)).toBe(false);
  });
});

describe("Orum call disposition parser", () => {
  it("maps CSV correlation columns and call details into a Contact activity", () => {
    const body = JSON.stringify({
      event: "call-disposition-added",
      payload: {
        datetime: "2026-12-18T09:30:00.000Z",
        "call duration": "86",
        disposition: "Meeting Booked",
        "list name": "December Finance Outreach",
        notes: "Prospect asked for a follow-up.",
        objections: "Timing",
        "recording URL": "https://recording.example.test/call/123",
        "user email address": "rep@example.test",
        "inbound or outbound call": "Outbound",
        "prospect name": "Alex Prospect",
        "prospect phone number": "+1 555 010 2222",
        SalesforceContactId: "003000000000001",
        SalesforceAccountId: "001000000000001",
        SalesforceCampaignId: "701000000000001",
        CampaignManagerCampaignId: "9d757237-e279-4d40-b979-65aa11f1a9bb",
      },
    });

    expect(parseOrumCallDisposition(body)).toMatchObject({
      salesforceContactId: "003000000000001",
      salesforceAccountId: "001000000000001",
      salesforceCampaignId: "701000000000001",
      campaignManagerCampaignId: "9d757237-e279-4d40-b979-65aa11f1a9bb",
      contactName: "Alex Prospect",
      mobilePhone: "+1 555 010 2222",
      disposition: "Meeting Booked",
      durationSeconds: 86,
      notes: "Prospect asked for a follow-up.",
      objections: "Timing",
      recordingUrl: "https://recording.example.test/call/123",
      userEmail: "rep@example.test",
      direction: "Outbound",
    });
    expect(parseOrumCallDisposition(body)?.eventKey).toMatch(/^[a-f0-9]{64}$/);
  });

  it("ignores events other than call-disposition-added", () => {
    expect(parseOrumCallDisposition(JSON.stringify({ event: "different-event", payload: {} }))).toBeNull();
  });

  it("requires the correlation identifiers retained in the Orum CSV", () => {
    const body = JSON.stringify({ event: "call-disposition-added", payload: { disposition: "No Answer" } });
    expect(() => parseOrumCallDisposition(body)).toThrow(/CampaignManagerCampaignId/);
  });
});
