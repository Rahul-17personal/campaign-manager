import { createHash, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

const authority = "https://login.microsoftonline.com/" + encodeURIComponent(env.MICROSOFT_TENANT_ID);
const authorizeEndpoint = authority + "/oauth2/v2.0/authorize";
const tokenEndpoint = authority + "/oauth2/v2.0/token";

export function createMicrosoftPkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildMicrosoftAuthorizeUrl(state: string, challenge: string) {
  const url = new URL(authorizeEndpoint);
  url.searchParams.set("client_id", env.MICROSOFT_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("redirect_uri", env.MICROSOFT_REDIRECT_URI);
  url.searchParams.set("scope", env.MICROSOFT_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export type MicrosoftTokenResponse = {
  token_type: string;
  scope?: string;
  expires_in: number;
  ext_expires_in?: number;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
};

async function readTokenResponse(response: Response) {
  const body = await response.json() as MicrosoftTokenResponse & {
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new Error(body.error_description || body.error || "Microsoft OAuth token request failed.");
  }
  return body;
}

export async function exchangeMicrosoftCode(code: string, verifier: string) {
  if (!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET) {
    throw new Error("Set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in .env before connecting Outlook.");
  }
  const body = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID,
    client_secret: env.MICROSOFT_CLIENT_SECRET,
    grant_type: "authorization_code",
    code,
    redirect_uri: env.MICROSOFT_REDIRECT_URI,
    code_verifier: verifier,
    scope: env.MICROSOFT_SCOPES,
  });
  return readTokenResponse(await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  }));
}

export async function refreshMicrosoftToken(refreshToken: string) {
  const body = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID,
    client_secret: env.MICROSOFT_CLIENT_SECRET,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    redirect_uri: env.MICROSOFT_REDIRECT_URI,
    scope: env.MICROSOFT_SCOPES,
  });
  return readTokenResponse(await fetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  }));
}
