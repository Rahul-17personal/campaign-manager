import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign } from "@/lib/campaigns/storage";
import { draftCampaignEmail } from "@/lib/ai/draft-campaign-email";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };
const schema = z.object({ prompt: z.string().trim().max(4000).optional().default("") });

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-email-draft");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "Draft prompt is too long or invalid." }, { status: 400 });

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if ((campaign.channel ?? "EMAIL") !== "EMAIL") {
      return NextResponse.json({ error: "AI email drafts are only available for Email campaigns." }, { status: 409 });
    }
    const draft = await draftCampaignEmail(campaign, parsed.data.prompt);
    return NextResponse.json({ draft }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "AI email draft could not be generated.",
    }, { status: 502 });
  }
}
