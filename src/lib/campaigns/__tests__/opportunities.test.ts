import { describe, expect, it } from "vitest";
import {
  associateCampaignOpportunities,
  summarizeCampaignOpportunities,
  type OpportunityAssociationInput,
} from "../opportunities";

const opp = (
  id: string,
  values: Partial<OpportunityAssociationInput> = {},
): OpportunityAssociationInput => ({
  id,
  name: "Opportunity " + id,
  accountId: null,
  campaignId: null,
  stageName: "Prospecting",
  isClosed: false,
  isWon: false,
  closeDate: null,
  salesforceUrl: "https://example.my.salesforce.com/lightning/r/Opportunity/" + id + "/view",
  ...values,
});

describe("campaign opportunity associations", () => {
  it("includes opportunities from linked Accounts and direct Primary Campaign Source", () => {
    const opportunities = associateCampaignOpportunities(
      ["001000000000001"],
      "701000000000001",
      [
        opp("006000000000001", { accountId: "001000000000001" }),
        opp("006000000000002", { campaignId: "701000000000001", isClosed: true, isWon: true }),
        opp("006000000000003", { accountId: "001000000000002" }),
      ],
    );
    expect(opportunities.map((item) => item.id)).toEqual([
      "006000000000002",
      "006000000000001",
    ]);
    expect(opportunities[0].outcome).toBe("CLOSED_WON");
    expect(opportunities[0].association).toBe("PRIMARY_CAMPAIGN");
  });

  it("deduplicates an opportunity that matches both relationships and classifies closed outcomes using IsWon", () => {
    const opportunities = associateCampaignOpportunities(
      ["001000000000001"],
      "701000000000001",
      [
        opp("006000000000001", {
          accountId: "001000000000001",
          campaignId: "701000000000001",
          isClosed: true,
          isWon: true,
          stageName: "Closed - Successful",
        }),
        opp("006000000000002", {
          accountId: "001000000000001",
          isClosed: true,
          isWon: false,
          stageName: "Closed - No Deal",
        }),
        opp("006000000000003", { accountId: "001000000000001" }),
      ],
    );

    expect(opportunities).toHaveLength(3);
    expect(opportunities.find((item) => item.id === "006000000000001")?.association).toBe("PRIMARY_CAMPAIGN");
    expect(opportunities.find((item) => item.id === "006000000000002")?.outcome).toBe("CLOSED_LOST");
    expect(summarizeCampaignOpportunities(opportunities)).toEqual({
      total: 3,
      open: 1,
      closedWon: 1,
      closedLost: 1,
    });
  });
});
