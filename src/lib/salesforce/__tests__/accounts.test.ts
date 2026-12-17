import { describe, expect, it, vi } from "vitest";
import { campaignFilterSchema } from "@/lib/campaigns/filter-schema";
import { mapContactSearchRecords, prepareContactSearch } from "../accounts";

const contactFieldNames = [
  "Id",
  "AccountId",
  "Email",
  "Phone",
  "FirstName",
  "LastName",
  "Name",
  "HasOptedOutOfEmail",
  "DoNotCall",
  "Title",
];

function makeClient() {
  return {
    describeObject: vi.fn().mockResolvedValue({
      fields: contactFieldNames.map((name) => ({ name, label: name })),
    }),
  };
}

describe("Salesforce Contact audience query", () => {
  it("queries all accessible Contacts, including those without Accounts, when no Account filters are active", async () => {
    const client = makeClient();
    const filters = campaignFilterSchema.parse({});
    const prepared = await prepareContactSearch(client as never, filters);

    expect(prepared.soql).toContain("FROM Contact");
    expect(prepared.soql).not.toContain("WHERE AccountId IN");
    expect(prepared.soql).toContain("ORDER BY Name");
    expect(prepared.accountCountSoql).toContain("COUNT_DISTINCT(AccountId)");
    expect(prepared.accountCountSoql).not.toContain("WHERE");
  });

  it("applies Account semi-join only when an Account filter is selected", async () => {
    const client = makeClient();
    const filters = campaignFilterSchema.parse({
      regions: ["United States"],
      industries: ["Technology"],
    });
    const prepared = await prepareContactSearch(client as never, filters);

    expect(prepared.soql).toContain("WHERE AccountId IN (SELECT Id FROM Account WHERE");
    expect(prepared.soql).toContain("Industry IN ('Technology')");
    expect(prepared.soql).toContain("Country__c IN ('United States')");
    expect(prepared.accountCountSoql).toContain("COUNT_DISTINCT(AccountId)");
    expect(prepared.accountCountSoql).toContain("Industry IN ('Technology')");
    expect(prepared.accountCountSoql).toContain("Country__c IN ('United States')");
  });

  it("applies country, state, time zone and Account HQ region as separate Account filters", async () => {
    const client = makeClient();
    const filters = campaignFilterSchema.parse({
      countries: ["United States"],
      states: ["California"],
      timeZones: ["Pacific"],
      hqRegions: ["North America"],
    });
    const prepared = await prepareContactSearch(client as never, filters);

    expect(prepared.soql).toContain("Country__c IN ('United States')");
    expect(prepared.soql).toContain("State__c IN ('California')");
    expect(prepared.soql).toContain("Time_zone__c IN ('Pacific')");
    expect(prepared.soql).toContain("Account_HQ_Region_c__c IN ('North America')");
    expect(prepared.accountCountSoql).toContain("Time_zone__c IN ('Pacific')");
    expect(prepared.accountCountSoql).toContain("Account_HQ_Region_c__c IN ('North America')");
    expect(prepared.soql).not.toContain("BillingCountry");
    expect(prepared.soql).not.toContain("BillingState");
  });

  it("keeps Contacts without Account relationships in the unfiltered result mapping", async () => {
    const prepared = await prepareContactSearch(
      makeClient() as never,
      campaignFilterSchema.parse({}),
    );
    const mapped = mapContactSearchRecords(
      [{
        Id: "003000000000001",
        AccountId: null,
        Name: "Unassigned Contact",
        FirstName: "Unassigned",
        LastName: "Contact",
        Email: "contact@example.test",
        Phone: "",
        Account: null,
      }],
      prepared.fields,
    );

    expect(mapped.accounts).toHaveLength(0);
    expect(mapped.contacts).toHaveLength(1);
    expect(mapped.contacts[0].accountId).toBe("");
    expect(mapped.contacts[0].name).toBe("Unassigned Contact");
  });
});
