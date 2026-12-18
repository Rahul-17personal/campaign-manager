const ALLOWED_TAGS = new Set([
  "p", "br", "strong", "b", "em", "i", "u", "ul", "ol", "li",
  "h1", "h2", "h3", "blockquote", "div", "span", "a", "img",
]);

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeEmailHtml(input: string) {
  let html = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|form|video|audio)[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(script|style|iframe|object|embed|form|video|audio)[^>]*\/?\s*>/gi, "");

  html = html.replace(/<\/?([a-z0-9-]+)\b([^>]*)>/gi, (full, rawTag: string, rawAttributes: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return "";
    if (full.startsWith("</")) return tag === "br" ? "" : "</" + tag + ">";

    if (tag === "img") {
      const src = rawAttributes.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const contentId = src?.[1] ?? src?.[2] ?? src?.[3] ?? "";
      if (!/^cid:[A-Za-z0-9._-]+$/i.test(contentId)) return "";
      const alt = rawAttributes.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      return '<img src="' + escapeHtml(contentId) + '" alt="' + escapeHtml(alt?.[1] ?? alt?.[2] ?? "") + '" />';
    }
    if (tag !== "a") return tag === "br" ? "<br>" : "<" + tag + ">";
    const href = rawAttributes.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const target = rawAttributes.match(/\btarget\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const value = href?.[1] ?? href?.[2] ?? href?.[3] ?? "";
    if (!/^(https?:|mailto:)/i.test(value.trim())) return "<a>";
    const targetValue = target?.[1] ?? target?.[2] ?? target?.[3] ?? "";
    return '<a href="' + escapeHtml(value) + '"' + (targetValue === "_blank" ? ' target="_blank" rel="noopener noreferrer"' : "") + ">";
  });

  return html.trim();
}

export type EmailMergeContact = {
  firstName: string | null;
  lastName: string | null;
  email: string;
  accountName?: string | null;
  accountIndustry?: string | null;
};

export function personalizeEmailText(template: string, contact: EmailMergeContact, campaignName: string, senderName = "Your account team") {
  const values: Record<string, string> = {
    senderName,
    firstName: contact.firstName || "there",
    lastName: contact.lastName || "",
    fullName: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "there",
    email: contact.email,
    accountName: contact.accountName || "your organization",
    industry: contact.accountIndustry || "your industry",
    campaignName,
  };
  return template.replace(/\{\{\s*(firstName|lastName|fullName|email|accountName|industry|campaignName|senderName)\s*\}\}/gi, (_match, key: string) => {
    const actualKey = Object.keys(values).find((candidate) => candidate.toLowerCase() === key.toLowerCase()) ?? "firstName";
    return escapeHtml(values[actualKey]);
  });
}
