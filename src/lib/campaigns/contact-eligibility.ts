export type EligibilityChannel = "email" | "call";

export type NormalizedContactEligibility = {
  email?: string;
  phone?: string;
  mobilePhone?: string;
  hasOptedOutOfEmail?: boolean;
  doNotCall?: boolean;
  engaged?: boolean;
  engagementWindowDays?: number;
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
    if (!contact.mobilePhone?.trim()) reasons.push("Missing mobile phone number.");
    if (typeof contact.doNotCall !== "boolean") {
      reasons.push("Do Not Call status could not be verified.");
    } else if (contact.doNotCall) {
      reasons.push("Contact is marked Do Not Call.");
    }
  }

  if (contact.engaged === true) {
    const days = contact.engagementWindowDays ?? 90;
    reasons.push(`Contact already has logged engagement within the last ${days} days.`);
  }

  return { eligible: reasons.length === 0, reasons };
}
