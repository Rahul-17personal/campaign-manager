import { describe, expect, it } from "vitest";
import { deriveCampaignAccounts } from "../accounts";

describe("deriveCampaignAccounts", () => {
  it("adds each parent Account once and counts all Contacts assigned to it", () => {
    const accounts = deriveCampaignAccounts([
      { salesforceAccountId: "001000000000001", accountName: "Acme", accountIndustry: "Technology" },
      { salesforceAccountId: "001000000000001", accountName: "Acme", accountIndustry: "Technology" },
      { salesforceAccountId: "001000000000002", accountName: "Beta", accountIndustry: "Manufacturing" },
    ]);

    expect(accounts).toEqual([
      {
        salesforceAccountId: "001000000000001",
        accountName: "Acme",
        accountIndustry: "Technology",
        contactCount: 2,
      },
      {
        salesforceAccountId: "001000000000002",
        accountName: "Beta",
        accountIndustry: "Manufacturing",
        contactCount: 1,
      },
    ]);
  });

  it("does not create duplicate or placeholder Accounts for Contacts without a parent Account", () => {
    const accounts = deriveCampaignAccounts([
      { salesforceAccountId: null, accountName: null, accountIndustry: null },
      { salesforceAccountId: "", accountName: null, accountIndustry: null },
      { salesforceAccountId: "001000000000001", accountName: null, accountIndustry: null },
      { salesforceAccountId: "001000000000001", accountName: "Acme", accountIndustry: "Technology" },
    ]);

    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      salesforceAccountId: "001000000000001",
      accountName: "Acme",
      accountIndustry: "Technology",
      contactCount: 2,
    });
  });
});
