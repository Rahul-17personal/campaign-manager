import { env } from "@/lib/env";

export type PowerAutomateCredentials = {
  flowUrl: string;
  sharedSecret: string;
  senderEmail: string;
  displayName: string;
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
    throw new Error("Set POWER_AUTOMATE_FLOW_URL in .env to your complete Power Automate HTTP trigger URL.");
  }
  const allowedHost = url.hostname.endsWith(".logic.azure.com")
    || url.hostname.endsWith(".api.powerplatform.com");
  if (url.protocol !== "https:" || !allowedHost || !url.searchParams.has("sig")) {
    throw new Error("POWER_AUTOMATE_FLOW_URL must be the signed HTTPS URL copied from your Power Automate HTTP request trigger, including its signature (sig) parameter.");
  }
  return url.toString();
}

export function getPowerAutomateEnvironmentSettings() {
  const flowUrl = env.POWER_AUTOMATE_FLOW_URL.trim();
  const sharedSecret = env.POWER_AUTOMATE_SHARED_SECRET.trim();
  if (!flowUrl && !sharedSecret) return null;
  if (!flowUrl || !sharedSecret) {
    throw new Error("Set both POWER_AUTOMATE_FLOW_URL and POWER_AUTOMATE_SHARED_SECRET in .env, then restart npm run dev.");
  }
  if (sharedSecret.length < 24) {
    throw new Error("POWER_AUTOMATE_SHARED_SECRET must be at least 24 characters long.");
  }
  return { flowUrl: validatePowerAutomateFlowUrl(flowUrl), sharedSecret };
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

export function verifyPowerAutomateFlow(flowUrl: string, sharedSecret: string): Promise<PowerAutomateCredentials>;
export function verifyPowerAutomateFlow(): Promise<PowerAutomateCredentials | null>;
export async function verifyPowerAutomateFlow(flowUrlOverride?: string, sharedSecretOverride?: string): Promise<PowerAutomateCredentials | null> {
  let settings = getPowerAutomateEnvironmentSettings();
  if (flowUrlOverride !== undefined || sharedSecretOverride !== undefined) {
    if (!flowUrlOverride || !sharedSecretOverride) {
      throw new Error("Both Power Automate flow URL and shared secret must be provided together.");
    }
    if (sharedSecretOverride.trim().length < 24) {
      throw new Error("Use a shared secret of at least 24 characters.");
    }
    settings = {
      flowUrl: validatePowerAutomateFlowUrl(flowUrlOverride),
      sharedSecret: sharedSecretOverride.trim(),
    };
  }
  if (!settings) return null;
  const response = await invokePowerAutomate(settings.flowUrl, settings.sharedSecret, { action: "verify" });
  if (response.connected !== true || !response.senderEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(response.senderEmail)) {
    throw new Error("The flow responded, but did not return a verified senderEmail. Add 'Get my profile (V2)' and the verification Response step from docs/POWER_AUTOMATE.md.");
  }
  return {
    flowUrl: settings.flowUrl,
    sharedSecret: settings.sharedSecret,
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
    senderEmail: response.senderEmail || credentials.senderEmail,
    displayName: response.displayName || credentials.displayName,
  };
}
