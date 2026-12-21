import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign } from "@/lib/campaigns/storage";
import { verifyPowerAutomateFlow, getPowerAutomateEnvironmentSettings } from "@/lib/email/power-automate-client";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-email-details");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if ((campaign.channel ?? "EMAIL") !== "EMAIL") {
      return NextResponse.json({ error: "This is a calling campaign. Open it from Calling campaigns instead." }, { status: 409 });
    }

    let configured = false;
    let sender: Awaited<ReturnType<typeof verifyPowerAutomateFlow>> = null;
    let senderError: string | null = null;
    try {
      configured = Boolean(getPowerAutomateEnvironmentSettings());
      sender = await verifyPowerAutomateFlow();
    } catch (error) {
      senderError = error instanceof Error ? error.message : "Power Automate flow verification failed.";
    }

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
      sender: sender ? {
        connected: true,
        configured,
        email: sender.senderEmail,
        displayName: sender.displayName,
        provider: "Power Automate",
      } : { connected: false, configured, email: null, displayName: null, provider: "Power Automate", error: senderError },
      batchLimit: 50,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign email details could not be loaded.",
    }, { status: 500 });
  }
}
