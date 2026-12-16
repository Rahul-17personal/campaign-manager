import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/auth/require-user";
import { parseCampaignPrompt } from "@/lib/ai/parse-campaign-prompt";

export const runtime = "nodejs";
const schema = z.object({ prompt: z.string().trim().min(3).max(1000) });
export async function POST(request: NextRequest) {
  try {
    await requireUser();
    const body = schema.parse(await request.json());
    return NextResponse.json({ filters: await parseCampaignPrompt(body.prompt) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to parse campaign prompt.";
    const status = message === "UNAUTHENTICATED" ? 401 : message.includes("not configured") ? 503 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}