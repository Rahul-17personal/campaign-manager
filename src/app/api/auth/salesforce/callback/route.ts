import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createSession } from "@/lib/auth/session";
import { exchangeSalesforceCode } from "@/lib/auth/salesforce-oauth";
import { encryptSecret } from "@/lib/security/crypto";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const jar = await cookies();
  const state = request.nextUrl.searchParams.get("state");
  const code = request.nextUrl.searchParams.get("code");
  const expectedState = jar.get("sf_oauth_state")?.value;
  const verifier = jar.get("sf_pkce_verifier")?.value;
  jar.delete("sf_oauth_state");
  jar.delete("sf_pkce_verifier");

  if (!state || !expectedState || state !== expectedState || !code || !verifier) {
    return NextResponse.redirect(new URL("/?authError=invalid_oauth_state", env.APP_URL));
  }

  try {
    const token = await exchangeSalesforceCode(code, verifier);
    const userInfoResponse = await fetch(token.id, {
      headers: { Authorization: \`Bearer \${token.access_token}\` },
      cache: "no-store",
    });
    if (!userInfoResponse.ok) throw new Error("Unable to read Salesforce identity.");
    const identity = await userInfoResponse.json() as {
      user_id: string; organization_id?: string; username?: string;
    };

    const user = await prisma.user.upsert({
      where: { salesforceUserId: identity.user_id },
      create: {
        salesforceUserId: identity.user_id,
        salesforceOrgId: identity.organization_id,
        salesforceUsername: identity.username,
        salesforceInstanceUrl: token.instance_url,
        salesforceAccessToken: encryptSecret(token.access_token),
        salesforceRefreshToken: token.refresh_token ? encryptSecret(token.refresh_token) : null,
        salesforceScopes: env.SALESFORCE_SCOPES.split(" "),
        timezone: env.APP_TIMEZONE,
      },
      update: {
        salesforceOrgId: identity.organization_id,
        salesforceUsername: identity.username,
        salesforceInstanceUrl: token.instance_url,
        salesforceAccessToken: encryptSecret(token.access_token),
        ...(token.refresh_token ? { salesforceRefreshToken: encryptSecret(token.refresh_token) } : {}),
      },
    });
    await createSession(user.id);
    log("info", "Salesforce user authenticated", { salesforceUserId: identity.user_id });
    return NextResponse.redirect(new URL("/dashboard", env.APP_URL));
  } catch (error) {
    log("error", "Salesforce OAuth callback failed", { error: error instanceof Error ? error.message : "unknown" });
    return NextResponse.redirect(new URL("/?authError=salesforce_login_failed", env.APP_URL));
  }
}