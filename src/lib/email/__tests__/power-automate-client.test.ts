import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sendPowerAutomateMail,
  validatePowerAutomateFlowUrl,
  verifyPowerAutomateFlow,
} from "../power-automate-client";

const flowUrl = "https://prod-00.westus.logic.azure.com/workflows/test/triggers/manual/paths/invoke?api-version=2016-10-01&sig=signature-value";
const sharedSecret = "campaign-manager-local-shared-secret-123456";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Power Automate flow URL validation", () => {
  it("accepts a signed HTTPS Logic Apps / Power Automate URL", () => {
    expect(validatePowerAutomateFlowUrl(flowUrl)).toBe(flowUrl);
  });

  it("accepts the newer Power Platform endpoint host", () => {
    expect(validatePowerAutomateFlowUrl(
      "https://default.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/test/triggers/manual/paths/invoke?sig=secret",
    )).toContain("api.powerplatform.com");
  });

  it("rejects HTTP, untrusted hosts, or a URL without the trigger signature", () => {
    expect(() => validatePowerAutomateFlowUrl("http://prod-00.westus.logic.azure.com/run?sig=x")).toThrow("HTTPS");
    expect(() => validatePowerAutomateFlowUrl("https://example.com/trigger?sig=x")).toThrow("HTTPS");
    expect(() => validatePowerAutomateFlowUrl("https://prod-00.westus.logic.azure.com/trigger")).toThrow("signature");
  });
});

describe("Power Automate connection verification", () => {
  it("posts the verify action with the shared-secret header and returns the sender identity", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      connected: true,
      senderEmail: "user@example.test",
      displayName: "Campaign Sender",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const verified = await verifyPowerAutomateFlow(flowUrl, sharedSecret);

    expect(verified.senderEmail).toBe("user@example.test");
    const options = fetchMock.mock.calls[0][1] as RequestInit;
    expect((options.headers as Record<string, string>)["x-campaign-manager-secret"]).toBe(sharedSecret);
    expect(JSON.parse(String(options.body))).toEqual({ action: "verify" });
  });

  it("rejects a flow that does not return a sender email", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      connected: true,
    }), { status: 200, headers: { "content-type": "application/json" } })));
    await expect(verifyPowerAutomateFlow(flowUrl, sharedSecret)).rejects.toThrow("senderEmail");
  });

  it("rejects a short shared secret before calling the flow", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(verifyPowerAutomateFlow(flowUrl, "short")).rejects.toThrow("at least 24 characters");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Power Automate email send", () => {
  it("sends one personalized message payload and maps file attachments to Outlook connector fields", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      accepted: true,
      senderEmail: "user@example.test",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendPowerAutomateMail({
      connection: {
        senderEmail: "user@example.test",
        displayName: "Campaign Sender",
        connectedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
      },
      flowUrl,
      sharedSecret,
    }, {
      to: "contact@example.test",
      cc: ["copy@example.test"],
      bcc: [],
      subject: "Hello Ada",
      html: "<p>Hello Ada</p>",
      attachments: [{ name: "brochure.pdf", contentBytes: "AQIDBA==" }],
    });

    expect(result.senderEmail).toBe("user@example.test");
    const options = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(options.body))).toMatchObject({
      action: "send",
      to: "contact@example.test",
      subject: "Hello Ada",
      cc: ["copy@example.test"],
      attachments: [{ Name: "brochure.pdf", ContentBytes: "AQIDBA==" }],
    });
  });
});
