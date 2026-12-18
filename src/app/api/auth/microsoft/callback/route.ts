import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { apiUser } from "@/lib/auth/api-user";
import { exchangeMicrosoftCode } from "@/lib/auth/microsoft-oauth";
import { saveMicrosoftMailbox } from "@/lib/email/mailbox-store";
import { env } from "@/lib/env";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

type MicrosoftProfile = {
  id?: string;
  displayName?: string;
  mail?: string | null;
  userPrincipalName?: string | null;
};

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "microsoft-oauth-callback");
  if (auth.response || !auth.user) return NextResponse.redirect(new URL("/?mailError=authentication_required", env.APP_URL));

  const jar = await cookies();
  const state = request.nextUrl.searchParams.get("state");
  const code = request.nextUrl.searchParams.get("code");
  const oauthError = request.nextUrl.searchParams.get("error");
  const expectedState = jar.get("ms_oauth_state")?.value;
  const verifier = jar.get("ms_pkce_verifier")?.value;
  const returnTo = jar.get("ms_return_to")?.value ?? "/campaigns";
  jar.delete("ms_oauth_state");
  jar.delete("ms_pkce_verifier");
  jar.delete("ms_return_to");

  const safeReturn = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/campaigns";
  if (oauthError) {
    return NextResponse.redirect(new URL(safeReturn + (safeReturn.includes("?") ? "&" : "?") + "mailError=access_denied", env.APP_URL));
  }
  if (!state || !expectedState || state !== expectedState || !code || !verifier) {
    return NextResponse.redirect(new URL(safeReturn + (safeReturn.includes("?") ? "&" : "?") + "mailError=invalid_oauth_state", env.APP_URL));
  }

  try {
    const token = await exchangeMicrosoftCode(code, verifier);
    if (!token.refresh_token) {
      throw new Error("Microsoft did not issue a refresh token. Ensure the delegated offline_access permission is requested.");
    }
    const profileResponse = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", {
      headers: { Authorization: "Bearer " + token.access_token },
      cache: "no-store",
    });
    if (!profileResponse.ok) throw new Error("Could not read the connected Microsoft 365 mailbox profile.");
    const profile = await profileResponse.json() as MicrosoftProfile;
    const email = profile.mail || profile.userPrincipalName;
    if (!profile.id || !email) throw new Error("Microsoft did not return a mailbox email address.");

    const mailbox = await saveMicrosoftMailbox(auth.user, {
      microsoftUserId: profile.id,
      displayName: profile.displayName || email,
      email,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresIn: token.expires_in,
      scopes: (token.scope || env.MICROSOFT_SCOPES).split(" "),
    });

    log("info", "Microsoft 365 mailbox connected", {
      salesforceUserId: auth.user.salesforceUserId,
      mailbox: mailbox.email,
    });
    return NextResponse.redirect(new URL(safeReturn + (safeReturn.includes("?") ? "&" : "?") + "mailbox=connected", env.APP_URL));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Microsoft mailbox connection failed.";
    log("error", "Microsoft OAuth callback failed", {
      salesforceUserId: auth.user.salesforceUserId,
      error: message,
    });
    return NextResponse.redirect(new URL(safeReturn + (safeReturn.includes("?") ? "&" : "?") + "mailError=connection_failed", env.APP_URL));
  }
}
