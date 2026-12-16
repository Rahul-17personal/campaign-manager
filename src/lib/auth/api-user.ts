import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { rateLimit } from "@/lib/security/rate-limit";

export async function apiUser(request: Request, action: string) {
  try {
    const user = await requireUser();
    const limit = rateLimit(user.id + ":" + action);
    if (!limit.allowed) {
      return { user: null, response: NextResponse.json({ error: "Rate limit exceeded. Please try again shortly." }, {
        status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000))) },
      }) };
    }
    return { user, response: null };
  } catch {
    return { user: null, response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) };
  }
}