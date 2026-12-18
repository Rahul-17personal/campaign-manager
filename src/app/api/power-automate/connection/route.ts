import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import {
  getPowerAutomateConnection,
  removePowerAutomateConnection,
  savePowerAutomateConnection,
} from "@/lib/email/power-automate-store";
import { verifyPowerAutomateFlow } from "@/lib/email/power-automate-client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const schema = z.object({
  flowUrl: z.string().trim().url().max(4000),
  sharedSecret: z.string().trim().min(24).max(300),
});

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "power-automate-connection-status");
  if (auth.response || !auth.user) return auth.response;
  const connection = await getPowerAutomateConnection(auth.user);
  return NextResponse.json({
    connected: Boolean(connection),
    connection,
    provider: "Power Automate",
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  const auth = await apiUser(request, "power-automate-connection-save");
  if (auth.response || !auth.user) return auth.response;

  const input = await request.json().catch(() => null);
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return NextResponse.json({
      error: "Enter the Power Automate HTTP trigger URL and the matching shared secret (at least 24 characters).",
      issues: parsed.error.issues,
    }, { status: 400 });
  }

  try {
    const verified = await verifyPowerAutomateFlow(parsed.data.flowUrl, parsed.data.sharedSecret);
    const connection = await savePowerAutomateConnection(auth.user, {
      flowUrl: verified.flowUrl,
      sharedSecret: parsed.data.sharedSecret,
      senderEmail: verified.senderEmail,
      displayName: verified.displayName,
    });
    log("info", "Power Automate email flow connected", {
      salesforceUserId: auth.user.salesforceUserId,
      senderEmail: connection.senderEmail,
    });
    return NextResponse.json({
      connected: true,
      connection,
      message: "Power Automate is connected. Emails will be sent using the Outlook connection configured in this flow.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Power Automate connection could not be verified.";
    log("error", "Power Automate connection verification failed", {
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await apiUser(request, "power-automate-connection-remove");
  if (auth.response || !auth.user) return auth.response;
  await removePowerAutomateConnection(auth.user);
  return NextResponse.json({ connected: false, message: "Power Automate connection removed." });
}
