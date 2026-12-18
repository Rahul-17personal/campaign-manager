import { NextRequest, NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { getLocalCampaign } from "@/lib/campaigns/storage";
import { getMicrosoftMailbox } from "@/lib/email/mailbox-store";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiUser(request, "campaign-email-details");
  if (auth.response || !auth.user) return auth.response;
  const { campaignId } = await context.params;

  try {
    const [campaign, mailbox] = await Promise.all([
      getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.user.salesforceUserId),
      getMicrosoftMailbox(auth.user),
    ]);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });

    const contacts = campaign.contacts.map((contact) => ({
      id: contact.salesforceContactId,
      name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
      email: contact.email,
      accountName: contact.accountName ?? null,
      industry: contact.accountIndustry ?? null,
      status: contact.emailSendStatus ?? "NOT_SENT",
      sentAt: contact.emailSentAt ?? null,
      sendError: contact.emailSendError ?? null,
    }));
    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        description: String(campaign.salesforceFields?.Description ?? ""),
        contactCount: contacts.length,
        lookbackDays: campaign.lookbackDays,
        contacts,
      },
      mailbox: mailbox ? {
        connected: true,
        email: mailbox.email,
        displayName: mailbox.displayName,
      } : { connected: false, email: null, displayName: null },
      batchLimit: 50,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign email details could not be loaded.",
    }, { status: 500 });
  }
}
