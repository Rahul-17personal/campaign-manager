import { describe, expect, it } from "vitest";
import { personalizeEmailText, sanitizeEmailHtml } from "../content";

describe("email content helpers", () => {
  it("personalizes first name, account, industry and sender merge fields", () => {
    const result = personalizeEmailText(
      "<p>Hi {{firstName}}, from {{senderName}} at {{accountName}} ({{industry}}).</p>",
      {
        firstName: "Asha",
        lastName: "Sharma",
        email: "asha@example.test",
        accountName: "Northwind",
        accountIndustry: "Finance",
      },
      "Finance outreach",
      "Rahul Rawat",
    );
    expect(result).toContain("Hi Asha");
    expect(result).toContain("Rahul Rawat");
    expect(result).toContain("Northwind");
    expect(result).toContain("Finance");
  });

  it("escapes Salesforce text values before inserting them into email HTML", () => {
    const result = personalizeEmailText(
      "<p>Hello {{firstName}}</p>",
      {
        firstName: "<img src=x onerror=alert(1)>",
        lastName: null,
        email: "test@example.test",
        accountName: null,
        accountIndustry: null,
      },
      "Test",
    );
    expect(result).toContain("&lt;img");
    expect(result).not.toContain("<img");
  });

  it("removes scripts, event handlers and unsafe links", () => {
    const result = sanitizeEmailHtml(
      '<p onclick="alert(1)">Hello</p><script>alert(1)</script><a href="javascript:alert(1)">bad</a>',
    );
    expect(result).toContain("<p>Hello</p>");
    expect(result).not.toContain("script");
    expect(result).not.toContain("onclick");
    expect(result).not.toContain("javascript:");
  });

  it("keeps safe CID inline images and HTTPS links", () => {
    const result = sanitizeEmailHtml(
      '<p>Photo <img src="cid:cm-image-123" onerror="alert(1)"><a href="https://example.com" target="_blank">Website</a></p>',
    );
    expect(result).toContain('src="cid:cm-image-123"');
    expect(result).toContain('href="https://example.com"');
    expect(result).not.toContain("onerror");
  });

  it("rejects remote image URLs from AI or pasted HTML", () => {
    const result = sanitizeEmailHtml('<p><img src="https://tracker.example/pixel.png"></p>');
    expect(result).not.toContain("<img");
  });
});
