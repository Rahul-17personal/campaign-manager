export type OpportunityAssociationInput = {
  id: string;
  name: string;
  accountId: string | null;
  campaignId: string | null;
  stageName: string;
  isClosed: boolean;
  isWon: boolean;
  closeDate: string | null;
  salesforceUrl: string;
};

export type CampaignOpportunity = OpportunityAssociationInput & {
  association: "PRIMARY_CAMPAIGN" | "ACCOUNT";
  outcome: "OPEN" | "CLOSED_WON" | "CLOSED_LOST";
};

export function associateCampaignOpportunities(
  accountIds: string[],
  salesforceCampaignId: string | null,
  opportunities: OpportunityAssociationInput[],
): CampaignOpportunity[] {
  const accounts = new Set(accountIds);
  const associated = new Map<string, CampaignOpportunity>();

  for (const opportunity of opportunities) {
    const isPrimaryCampaign = Boolean(
      salesforceCampaignId && opportunity.campaignId === salesforceCampaignId,
    );
    const isAccountLinked = Boolean(opportunity.accountId && accounts.has(opportunity.accountId));
    if (!isPrimaryCampaign && !isAccountLinked) continue;

    associated.set(opportunity.id, {
      ...opportunity,
      association: isPrimaryCampaign ? "PRIMARY_CAMPAIGN" : "ACCOUNT",
      outcome: opportunity.isClosed
        ? opportunity.isWon ? "CLOSED_WON" : "CLOSED_LOST"
        : "OPEN",
    });
  }

  return [...associated.values()].sort((a, b) =>
    Number(b.outcome === "CLOSED_WON") - Number(a.outcome === "CLOSED_WON")
    || a.name.localeCompare(b.name),
  );
}

export function summarizeCampaignOpportunities(opportunities: CampaignOpportunity[]) {
  return {
    total: opportunities.length,
    open: opportunities.filter((opportunity) => opportunity.outcome === "OPEN").length,
    closedWon: opportunities.filter((opportunity) => opportunity.outcome === "CLOSED_WON").length,
    closedLost: opportunities.filter((opportunity) => opportunity.outcome === "CLOSED_LOST").length,
  };
}
