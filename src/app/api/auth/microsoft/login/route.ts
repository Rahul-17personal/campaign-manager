import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { buildMicrosoftAuthorizeUrl, createMicrosoftPkcePair } from "@/lib/auth/microsoft-oauth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET) {
    return NextResponse.json({
      error: "Microsoft 365 connection is not configured. Set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in .env.",
    }, { status: 503 });
  }

  const state = randomBytes(32).toString("base64url");
  const { verifier, challenge } = createMicrosoftPkcePair();
  const jar = await cookies();
  const secure = env.NODE_ENV === "production";
  jar.set("ms_oauth_state", state, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 600 });
  jar.set("ms_pkce_verifier", verifier, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 600 });

  const url = new URL(request.url);
  const returnTo = url.searchParams.get("returnTo");
  const safeReturn = returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//")
    ? returnTo
    : "/campaigns";
  jar.set("ms_return_to", safeReturn, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 600 });

  return NextResponse.redirect(buildMicrosoftAuthorizeUrl(state, challenge));
}
