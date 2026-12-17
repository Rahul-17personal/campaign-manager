import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { env } from "@/lib/env";

const COOKIE = "campaign_manager_session";

function sessionSecret() {
  if (env.AUTH_SESSION_SECRET.length < 32) {
    throw new Error("AUTH_SESSION_SECRET must be configured with at least 32 characters before Salesforce login can create a session.");
  }
  return new TextEncoder().encode(env.AUTH_SESSION_SECRET);
}

export async function createSession(userId: string) {
  const secret = sessionSecret();
  const token = await new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("12h")
    .sign(secret);
  const jar = await cookies();
  jar.set(COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 12,
  });
}

export async function getSessionUserId(): Promise<string | null> {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token || env.AUTH_SESSION_SECRET.length < 32) return null;
  try {
    const { payload } = await jwtVerify(token, sessionSecret());
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

export async function destroySession() {
  const jar = await cookies();
  jar.delete(COOKIE);
}
