import { createHash, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

const authorizeUrl = new URL("/services/oauth2/authorize", env.SALESFORCE_LOGIN_URL);
const tokenUrl = new URL("/services/oauth2/token", env.SALESFORCE_LOGIN_URL);

export function createPkcePair() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function buildSalesforceAuthorizeUrl(state: string, challenge: string) {
  const url = new URL(authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.SALESFORCE_CLIENT_ID);
  url.searchParams.set("redirect_uri", env.SALESFORCE_REDIRECT_URI);
  url.searchParams.set("scope", env.SALESFORCE_SCOPES);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export type SalesforceTokenResponse = {
  access_token: string;
  refresh_token?: string;
  instance_url: string;
  id: string;
  token_type: string;
  issued_at?: string;
};

export async function exchangeSalesforceCode(code: string, verifier: string) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: env.SALESFORCE_CLIENT_ID,
    redirect_uri: env.SALESFORCE_REDIRECT_URI,
    code_verifier: verifier,
  });
  if (env.SALESFORCE_CLIENT_SECRET) body.set("client_secret", env.SALESFORCE_CLIENT_SECRET);
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Salesforce token exchange failed.");
  return (await response.json()) as SalesforceTokenResponse;
}

export async function refreshSalesforceToken(refreshToken: string) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: env.SALESFORCE_CLIENT_ID,
  });
  if (env.SALESFORCE_CLIENT_SECRET) body.set("client_secret", env.SALESFORCE_CLIENT_SECRET);
  const response = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Salesforce token refresh failed; please sign in again.");
  return (await response.json()) as Partial<SalesforceTokenResponse> & { access_token: string };
}