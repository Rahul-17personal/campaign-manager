import { describe, expect, it } from "vitest";
import { INDUSTRIES_BY_GROUP, INDUSTRY_GROUPS, SALESFORCE_INDUSTRIES, industryGroupFor } from "../industry-options";

describe("Salesforce industry filters", () => {
  it("contains the supplied Salesforce industry picklist values", () => {
    expect(SALESFORCE_INDUSTRIES).toContain("IT Services and IT Consulting");
    expect(SALESFORCE_INDUSTRIES).toContain("Banking & Financial Services");
    expect(SALESFORCE_INDUSTRIES).toContain("Food & Beverages");
  });

  it("maps industries to the supplied formula groups", () => {
    expect(industryGroupFor("Education")).toBe("Consumer/EdTech/Retail");
    expect(industryGroupFor("Automotive")).toBe("Industrial & Energy");
    expect(industryGroupFor("Banking")).toBe("BFSI");
    expect(industryGroupFor("Healthcare")).toBe("HCLS");
    expect(industryGroupFor("Technology")).toBe("Other");
  });

  it("includes every supplied picklist value in exactly one group", () => {
    const grouped = INDUSTRY_GROUPS.flatMap((group) => INDUSTRIES_BY_GROUP[group]);
    expect([...grouped].sort()).toEqual([...SALESFORCE_INDUSTRIES].sort());
    expect(new Set(grouped).size).toBe(SALESFORCE_INDUSTRIES.length);
  });
});
