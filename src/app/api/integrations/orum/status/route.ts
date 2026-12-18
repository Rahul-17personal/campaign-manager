import { NextRequest, NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { env } from "@/lib/env";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "orum-integration-status");
  if (auth.response || !auth.user) return auth.response;

  const configuredUrl = new URL("/api/integrations/orum/webhook", env.APP_URL).toString();
  return NextResponse.json({
    enabled: env.ORUM_ENABLED === "true",
    signingKeyConfigured: Boolean(env.ORUM_WEBHOOK_SIGNING_KEY.trim()),
    webhookUrl: configuredUrl,
    webhookRequiresPublicHttps: new URL(configuredUrl).protocol !== "https:"
      || ["localhost", "127.0.0.1", "::1"].includes(new URL(configuredUrl).hostname),
    event: "call-disposition-added",
    ingress: "Orum -> Campaign Manager",
    egress: "Campaign Manager -> Salesforce Task",
  }, { headers: { "Cache-Control": "no-store" } });
}
