export type CampaignAccountContact = {
  salesforceAccountId: string | null;
  accountName: string | null;
  accountIndustry: string | null;
};

export type CampaignAccountSummary = {
  salesforceAccountId: string;
  accountName: string;
  accountIndustry: string | null;
  contactCount: number;
};

/**
 * A Salesforce Campaign contains Campaign Members (Contacts or Leads), not
 * Account members. For Contacts, derive the campaign's Accounts from each
 * Contact.AccountId and de-duplicate by Salesforce Account ID.
 */
export function deriveCampaignAccounts(
  contacts: CampaignAccountContact[],
): CampaignAccountSummary[] {
  const accounts = new Map<string, CampaignAccountSummary>();

  for (const contact of contacts) {
    const accountId = contact.salesforceAccountId?.trim();
    if (!accountId) continue;

    const existing = accounts.get(accountId);
    if (existing) {
      existing.contactCount += 1;
      if (!existing.accountName && contact.accountName) existing.accountName = contact.accountName;
      if (!existing.accountIndustry && contact.accountIndustry) existing.accountIndustry = contact.accountIndustry;
      continue;
    }

    accounts.set(accountId, {
      salesforceAccountId: accountId,
      accountName: contact.accountName?.trim() || "",
      accountIndustry: contact.accountIndustry?.trim() || null,
      contactCount: 1,
    });
  }

  const summaries = [...accounts.values()];
  for (const account of summaries) {
    if (!account.accountName) account.accountName = "Unnamed Salesforce Account";
  }
  return summaries.sort((a, b) =>
    a.accountName.localeCompare(b.accountName) || a.salesforceAccountId.localeCompare(b.salesforceAccountId),
  );
}
