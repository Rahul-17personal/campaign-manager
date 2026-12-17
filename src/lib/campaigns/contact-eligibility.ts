export type EligibilityChannel = "email" | "call";

export type NormalizedContactEligibility = {
  email?: string;
  phone?: string;
  hasOptedOutOfEmail?: boolean;
  doNotCall?: boolean;
};

export function evaluateContactEligibility(
  channel: EligibilityChannel,
  contact: NormalizedContactEligibility,
): { eligible: boolean; reasons: string[] } {
  const reasons: string[] = [];

  if (channel === "email") {
    if (!contact.email?.trim()) reasons.push("Missing email address.");
    if (typeof contact.hasOptedOutOfEmail !== "boolean") {
      reasons.push("Email opt-out status could not be verified.");
    } else if (contact.hasOptedOutOfEmail) {
      reasons.push("Contact has opted out of email.");
    }
  } else {
    if (!contact.phone?.trim()) reasons.push("Missing phone number.");
    if (typeof contact.doNotCall !== "boolean") {
      reasons.push("Do Not Call status could not be verified.");
    } else if (contact.doNotCall) {
      reasons.push("Contact is marked Do Not Call.");
    }
  }

  return { eligible: reasons.length === 0, reasons };
}
