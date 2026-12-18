import { NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { getMicrosoftMailbox } from "@/lib/email/mailbox-store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await apiUser(request, "microsoft-mailbox-status");
  if (auth.response || !auth.user) return auth.response;
  const mailbox = await getMicrosoftMailbox(auth.user);
  return NextResponse.json({
    connected: Boolean(mailbox),
    mailbox: mailbox ? {
      email: mailbox.email,
      displayName: mailbox.displayName,
      connectedAt: mailbox.connectedAt,
    } : null,
  }, { headers: { "Cache-Control": "no-store" } });
}
