import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { buildSalesforceAuthorizeUrl, createPkcePair } from "@/lib/auth/salesforce-oauth";

export const runtime = "nodejs";

export async function GET() {
  if (!env.SALESFORCE_CLIENT_ID) {
    return NextResponse.json({ error: "Salesforce OAuth is not configured. Set SALESFORCE_CLIENT_ID." }, { status: 503 });
  }
  const state = randomBytes(32).toString("base64url");
  const { verifier, challenge } = createPkcePair();
  const jar = await cookies();
  jar.set("sf_oauth_state", state, { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 600 });
  jar.set("sf_pkce_verifier", verifier, { httpOnly: true, secure: env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 600 });
  return NextResponse.redirect(buildSalesforceAuthorizeUrl(state, challenge));
}