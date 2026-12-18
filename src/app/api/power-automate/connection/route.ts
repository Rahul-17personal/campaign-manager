import { NextRequest, NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { getPowerAutomateEnvironmentSettings, verifyPowerAutomateFlow } from "@/lib/email/power-automate-client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

// Credentials are server-side .env settings. This endpoint only verifies the
// flow and returns its Outlook profile; it never accepts or exposes secrets.
export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "power-automate-connection-status");
  if (auth.response || !auth.user) return auth.response;

  try {
    const configured = Boolean(getPowerAutomateEnvironmentSettings());
    const sender = await verifyPowerAutomateFlow();
    return NextResponse.json({
      connected: Boolean(sender),
      configured,
      sender: sender ? {
        email: sender.senderEmail,
        displayName: sender.displayName,
      } : null,
      provider: "Power Automate",
      message: sender ? "The configured Power Automate flow is connected." : "Set POWER_AUTOMATE_FLOW_URL and POWER_AUTOMATE_SHARED_SECRET in .env, then restart the app.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Power Automate connection could not be verified.";
    log("error", "Power Automate environment flow verification failed", {
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    return NextResponse.json({ connected: false, configured: true, sender: null, error: message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
