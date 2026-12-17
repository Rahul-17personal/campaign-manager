import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { promptResultSchema } from "@/lib/campaigns/filter-schema";

const client = env.ANTHROPIC_API_KEY ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }) : null;

export async function parseCampaignPrompt(prompt: string) {
  if (!client) throw new Error("AI prompt parsing is not configured. Set ANTHROPIC_API_KEY or use manual filters.");
  const response = await client.messages.create({
    model: env.ANTHROPIC_MODEL, max_tokens: 500,
    system: "Extract campaign intent. Return JSON only with exactly team, campaignType, countries, states, timeZones, hqRegions, industries, lookbackDays. Use strings for team and campaignType, arrays for countries, states, timeZones, hqRegions and industries, integer lookbackDays; default 90 and use empty arrays or strings when unspecified. Never write SOQL, code, or explanations.",
    messages: [{ role: "user", content: prompt }],
  });
  const block = response.content.find((item) => item.type === "text");
  if (!block || block.type !== "text") throw new Error("Claude did not return text.");
  const json = block.text.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
  return promptResultSchema.parse(JSON.parse(json));
}