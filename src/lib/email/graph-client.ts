import { env } from "@/lib/env";
import type { SalesforceAppUser } from "@/lib/auth/user-store";
import { refreshMicrosoftToken } from "@/lib/auth/microsoft-oauth";
import {
  getMicrosoftMailboxTokens,
  updateMicrosoftMailboxTokens,
} from "@/lib/email/mailbox-store";

export type GraphFileAttachment = {
  name: string;
  contentType: string;
  contentBytes: string;
  isInline?: boolean;
  contentId?: string;
};

async function accessToken(user: SalesforceAppUser) {
  const tokens = await getMicrosoftMailboxTokens(user);
  if (!tokens) throw new Error("Connect your Microsoft 365 mailbox before sending email.");
  if (Date.parse(tokens.mailbox.expiresAt) > Date.now()) return tokens.accessToken;

  const refreshed = await refreshMicrosoftToken(tokens.refreshToken);
  if (!refreshed.refresh_token) throw new Error("Microsoft did not return a replacement refresh token. Reconnect your Outlook mailbox.");
  await updateMicrosoftMailboxTokens(user, refreshed.access_token, refreshed.refresh_token, refreshed.expires_in);
  return refreshed.access_token;
}

export async function graphRequest<T>(
  user: SalesforceAppUser,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await accessToken(user);
  const response = await fetch("https://graph.microsoft.com/v1.0" + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string } };
    const message = payload.error?.message || response.statusText || "Microsoft Graph request failed.";
    const error = new Error(message);
    Object.assign(error, { status: response.status, code: payload.error?.code });
    throw error;
  }
  if (response.status === 202 || response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function sendGraphMail(
  user: SalesforceAppUser,
  input: {
    to: string;
    cc: string[];
    bcc: string[];
    subject: string;
    html: string;
    attachments: GraphFileAttachment[];
  },
) {
  const message = {
    subject: input.subject,
    body: { contentType: "HTML", content: input.html },
    toRecipients: [{ emailAddress: { address: input.to } }],
    ...(input.cc.length ? { ccRecipients: input.cc.map((address) => ({ emailAddress: { address } })) } : {}),
    ...(input.bcc.length ? { bccRecipients: input.bcc.map((address) => ({ emailAddress: { address } })) } : {}),
    ...(input.attachments.length ? {
      attachments: input.attachments.map((attachment) => ({
        "@odata.type": "#microsoft.graph.fileAttachment",
        name: attachment.name,
        contentType: attachment.contentType,
        contentBytes: attachment.contentBytes,
        ...(attachment.isInline ? { isInline: true, contentId: attachment.contentId } : {}),
      })),
    } : {}),
  };

  await graphRequest<void>(user, "/me/sendMail", {
    method: "POST",
    body: JSON.stringify({ message, saveToSentItems: true }),
  });
}
