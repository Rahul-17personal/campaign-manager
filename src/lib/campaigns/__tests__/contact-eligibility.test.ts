import { describe, expect, it } from "vitest";
import { evaluateContactEligibility } from "../contact-eligibility";

describe("evaluateContactEligibility", () => {
  it("allows email only when address is present and opt-out is explicitly false", () => {
    expect(evaluateContactEligibility("email", {
      email: "person@example.test",
      hasOptedOutOfEmail: false,
    })).toEqual({ eligible: true, reasons: [] });
  });

  it("excludes email opt-outs and missing addresses", () => {
    expect(evaluateContactEligibility("email", {
      email: "",
      hasOptedOutOfEmail: true,
    })).toEqual({
      eligible: false,
      reasons: ["Missing email address.", "Contact has opted out of email."],
    });
  });

  it("fails closed when email opt-out status cannot be verified", () => {
    expect(evaluateContactEligibility("email", {
      email: "person@example.test",
    }).eligible).toBe(false);
  });

  it("allows calling only when phone is present and Do Not Call is explicitly false", () => {
    expect(evaluateContactEligibility("call", {
      phone: "+1 555 0100",
      doNotCall: false,
    })).toEqual({ eligible: true, reasons: [] });
  });

  it("fails closed when Do Not Call status cannot be verified", () => {
    const result = evaluateContactEligibility("call", { phone: "+1 555 0100" });
    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain("Do Not Call status could not be verified.");
  });

  it("excludes missing phone numbers and Do Not Call contacts", () => {
    expect(evaluateContactEligibility("call", {
      phone: "",
      doNotCall: true,
    })).toEqual({
      eligible: false,
      reasons: ["Missing phone number.", "Contact is marked Do Not Call."],
    });
  });
});
