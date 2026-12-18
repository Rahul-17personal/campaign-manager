import type { PowerAutomateConnection } from "@/lib/email/power-automate-store";

export type PowerAutomateCredentials = {
  connection: {
    senderEmail: string;
    displayName: string;
    connectedAt: string;
    lastVerifiedAt: string;
  };
  flowUrl: string;
  sharedSecret: string;
};

export type PowerAutomateAttachment = {
  name: string;
  contentBytes: string;
};

type FlowResponse = {
  success?: boolean;
  connected?: boolean;
  accepted?: boolean;
  senderEmail?: string;
  displayName?: string;
  message?: string;
  error?: string;
};

export function validatePowerAutomateFlowUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Paste a valid Power Automate HTTP trigger URL.");
  }
  const allowedHost = url.hostname.endsWith(".logic.azure.com")
    || url.hostname.endsWith(".api.powerplatform.com");
  if (url.protocol !== "https:" || !allowedHost || !url.searchParams.has("sig")) {
    throw new Error("Use the HTTPS URL copied from a Power Automate 'When an HTTP request is received' trigger. The trigger URL must include its signature (sig).");
  }
  return url.toString();
}

async function invokePowerAutomate(
  flowUrl: string,
  sharedSecret: string,
  payload: Record<string, unknown>,
): Promise<FlowResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch(flowUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-campaign-manager-secret": sharedSecret,
      },
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: controller.signal,
    });
    const body = await response.json().catch(() => ({})) as FlowResponse;
    if (!response.ok) {
      const error = new Error(body.error || body.message || "Power Automate returned HTTP " + response.status + ".");
      Object.assign(error, { status: response.status });
      throw error;
    }
    if (body.success !== true) {
      throw new Error(body.error || body.message || "Power Automate did not confirm the operation. Check the flow's run history.");
    }
    return body;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      const timeoutError = new Error("Power Automate did not respond within 2 minutes. Check the flow run history before retrying.");
      Object.assign(timeoutError, { status: 504 });
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function verifyPowerAutomateFlow(flowUrl: string, sharedSecret: string) {
  const safeUrl = validatePowerAutomateFlowUrl(flowUrl);
  if (sharedSecret.trim().length < 24) {
    throw new Error("Use a shared secret of at least 24 characters in both Campaign Manager and your Power Automate flow.");
  }
  const response = await invokePowerAutomate(safeUrl, sharedSecret, { action: "verify" });
  if (response.connected !== true || !response.senderEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(response.senderEmail)) {
    throw new Error("The flow responded, but did not return a verified senderEmail. Add the 'Get my profile (V2)' and Response steps shown in the Campaign Manager setup guide.");
  }
  return {
    flowUrl: safeUrl,
    senderEmail: response.senderEmail,
    displayName: response.displayName || response.senderEmail,
  };
}

export async function sendPowerAutomateMail(
  credentials: PowerAutomateCredentials,
  input: {
    to: string;
    cc: string[];
    bcc: string[];
    subject: string;
    html: string;
    attachments: PowerAutomateAttachment[];
  },
) {
  const response = await invokePowerAutomate(credentials.flowUrl, credentials.sharedSecret, {
    action: "send",
    to: input.to,
    subject: input.subject,
    html: input.html,
    cc: input.cc,
    bcc: input.bcc,
    attachments: input.attachments.map((attachment) => ({
      Name: attachment.name,
      ContentBytes: attachment.contentBytes,
    })),
  });
  if (response.accepted !== true) {
    throw new Error(response.error || response.message || "Power Automate did not confirm that Outlook accepted this email.");
  }
  return {
    senderEmail: response.senderEmail || credentials.connection.senderEmail,
    displayName: response.displayName || credentials.connection.displayName,
  };
}
