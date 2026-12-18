import Anthropic from "@anthropic-ai/sdk";
import { env } from "@/lib/env";
import { sanitizeEmailHtml } from "@/lib/email/content";
import type { LocalCampaign } from "@/lib/campaigns/storage";

export type CampaignEmailDraft = {
  subject: string;
  html: string;
  plainText: string;
  source: "claude" | "industry-template";
  industries: string[];
};

function uniqueIndustries(campaign: LocalCampaign) {
  return [...new Set(
    campaign.contacts.map((contact) => contact.accountIndustry?.trim()).filter((value): value is string => Boolean(value)),
  )].sort();
}

function industryTemplate(campaign: LocalCampaign, industries: string[]): CampaignEmailDraft {
  const industryLabel = industries.length === 1 ? industries[0] : "your industry";
  const subject = "An idea for {{accountName}}";
  const html = [
    "<p>Hi {{firstName}},</p>",
    "<p>I’m reaching out because teams in the <strong>{{industry}}</strong> sector are continually looking for practical ways to improve their customer engagement and business development efforts.</p>",
    "<p>I thought it could be useful to connect and learn what your team at <strong>{{accountName}}</strong> is currently prioritising.</p>",
    "<p>Would you be open to a brief conversation next week?</p>",
    "<p>Best regards,<br>{{senderName}}</p>",
  ].join("");
  const plainText = [
    "Hi {{firstName}},",
    "",
    "I’m reaching out because teams in the " + industryLabel + " sector are continually looking for practical ways to improve their customer engagement and business development efforts.",
    "",
    "I thought it could be useful to connect and learn what your team at {{accountName}} is currently prioritising.",
    "",
    "Would you be open to a brief conversation next week?",
    "",
    "Best regards,",
    "{{senderName}}",
  ].join("\n");
  return { subject, html: sanitizeEmailHtml(html), plainText, source: "industry-template", industries };
}

function extractJson(text: string) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("AI email draft did not return a valid JSON object.");
  return JSON.parse(cleaned.slice(start, end + 1)) as { subject?: unknown; html?: unknown; plainText?: unknown };
}

export async function draftCampaignEmail(campaign: LocalCampaign, userPrompt = ""): Promise<CampaignEmailDraft> {
  const industries = uniqueIndustries(campaign);
  const key = env.ANTHROPIC_API_KEY;
  if (!key) {
    if (userPrompt.trim()) throw new Error("AI drafting is not configured. Add ANTHROPIC_API_KEY to .env to use prompt-based drafting.");
    return industryTemplate(campaign, industries);
  }

  const client = new Anthropic({ apiKey: key });
  const system = [
    "You write concise, credible B2B outreach emails for a human sales professional.",
    "Return JSON only with keys subject, html, plainText.",
    "Use these exact personalization placeholders where appropriate: {{firstName}}, {{lastName}}, {{fullName}}, {{email}}, {{accountName}}, {{industry}}, {{campaignName}}, {{senderName}}.",
    "The email will be sent individually to each recipient. Include {{firstName}} in the greeting, and tailor the context to that recipient's account industry using {{industry}}.",
    "Use clean email-safe HTML only: p, br, strong, em, u, ul, ol, li, a, h2, h3, blockquote. No CSS, scripts, images, tables, or external tracking pixels.",
    "Do not invent customer results, statistics, case studies, certifications, product features, or claims not included in the user prompt or campaign description.",
    "Keep the email professional, specific, natural and reasonably short. Include one clear call to action. Avoid exaggerated sales language.",
  ].join(" ");

  const context = {
    campaignName: campaign.name,
    campaignDescription: String(campaign.salesforceFields?.Description ?? ""),
    campaignType: String(campaign.salesforceFields?.Type ?? ""),
    industries: industries.length ? industries : campaign.industries,
    recipientCount: campaign.contacts.filter((contact) => contact.email).length,
    defaultMergeFields: ["{{firstName}}", "{{accountName}}", "{{industry}}", "{{campaignName}}"],
  };
  const request = userPrompt.trim()
    ? "User's drafting instructions:\n" + userPrompt.trim()
    : "Create the default first-touch email based on the saved Accounts' Salesforce industries. Where the campaign spans multiple industries, use the {{industry}} merge field so each recipient receives wording appropriate to their own Account. Make the call to action a short introductory conversation. Do not claim that the sender has previously interacted with the recipient.";
  const response = await client.messages.create({
    model: env.ANTHROPIC_MODEL,
    max_tokens: 1400,
    system,
    messages: [{
      role: "user",
      content: "Campaign context:\n" + JSON.stringify(context) + "\n\n" + request,
    }],
  });
  const block = response.content.find((item) => item.type === "text");
  if (!block || block.type !== "text") throw new Error("Claude did not return an email draft.");
  const result = extractJson(block.text);
  if (typeof result.subject !== "string" || typeof result.html !== "string") {
    throw new Error("Claude's email draft is missing a subject or HTML body.");
  }
  const subject = result.subject.trim().slice(0, 255);
  const html = sanitizeEmailHtml(result.html);
  const plainText = typeof result.plainText === "string"
    ? result.plainText.slice(0, 20000)
    : result.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!subject || !html) throw new Error("Claude returned an empty email subject or body.");
  return { subject, html, plainText, source: "claude", industries };
}
