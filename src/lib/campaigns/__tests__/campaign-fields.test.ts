import { describe, expect, it, vi } from "vitest";
import type { SalesforceClient } from "@/lib/salesforce/client";
import { buildSalesforceCampaignFields, campaignDetailsSchema } from "../campaign-fields";

const standardFields = [
  { name: "Name", createable: true },
  { name: "OwnerId", createable: true },
  { name: "Type", createable: true, picklistValues: [
    { active: true, value: "Email" },
    { active: false, value: "Retired Type" },
  ] },
  { name: "Status", createable: true, picklistValues: [
    { active: true, value: "Planned" },
    { active: true, value: "In Progress" },
    { active: false, value: "Retired Status" },
  ] },
  { name: "IsActive", createable: true },
  { name: "StartDate", createable: true },
  { name: "EndDate", createable: true },
  { name: "Description", createable: true },
  { name: "BudgetedCost", createable: true },
  { name: "ActualCost", createable: true },
  { name: "ExpectedResponse", createable: true },
  { name: "ExpectedRevenue", createable: true },
  { name: "NumberSent", createable: true },
  { name: "CurrencyIsoCode", createable: true, picklistValues: [
    { active: true, value: "USD" },
    { active: false, value: "OLD" },
  ] },
  { name: "ParentId", createable: true },
  { name: "CampaignMemberRecordTypeId", createable: true },
];

function fakeClient() {
  return {
    describeObject: vi.fn().mockResolvedValue({ createable: true, fields: standardFields }),
    query: vi.fn().mockResolvedValue({ records: [{ Id: "001000000000001" }] }),
  } as unknown as SalesforceClient;
}

describe("campaignDetailsSchema", () => {
  it("requires Campaign Type and Status and accepts optional planning details", () => {
    const parsed = campaignDetailsSchema.parse({
      type: "Email",
      status: "Planned",
      isActive: true,
      startDate: "2026-12-17",
      endDate: "2026-12-31",
      budgetedCost: 1500,
      actualCost: 250,
      expectedResponse: 12.5,
      expectedRevenue: 9000,
      numSent: 0,
    });
    expect(parsed.type).toBe("Email");
    expect(parsed.status).toBe("Planned");
    expect(parsed.numSent).toBe(0);
  });

  it("rejects End Date earlier than Start Date", () => {
    const result = campaignDetailsSchema.safeParse({
      type: "Email",
      status: "Planned",
      startDate: "2026-12-31",
      endDate: "2026-12-17",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a client-supplied Campaign Owner", () => {
    const result = campaignDetailsSchema.safeParse({
      type: "Email",
      status: "Planned",
      ownerId: "005000000000999",
    });
    expect(result.success).toBe(false);
  });

  it("rejects expected response outside the percentage range", () => {
    const result = campaignDetailsSchema.safeParse({
      type: "Email",
      status: "Planned",
      expectedResponse: 101,
    });
    expect(result.success).toBe(false);
  });
});

describe("buildSalesforceCampaignFields", () => {
  it("maps user-entered details to Salesforce API fields without modifying Campaign Name", async () => {
    const client = fakeClient();
    const details = campaignDetailsSchema.parse({
      type: "Email",
      status: "Planned",
      isActive: true,
      startDate: "2026-12-17",
      endDate: "2026-12-31",
      description: "Testing purpose",
      budgetedCost: 1500,
      actualCost: 250,
      expectedResponse: 12.5,
      expectedRevenue: 9000,
      numSent: 3,
      currencyIsoCode: "USD",
      ownerId: "005000000000001",
      parentId: "001000000000001",
      campaignMemberRecordTypeId: "012000000000001",
    });
    const values = await buildSalesforceCampaignFields(client, details);

    expect(values).toMatchObject({
      Type: "Email",
      Status: "Planned",
      IsActive: true,
      StartDate: "2026-12-17",
      EndDate: "2026-12-31",
      Description: "Testing purpose",
      BudgetedCost: 1500,
      ActualCost: 250,
      ExpectedResponse: 12.5,
      ExpectedRevenue: 9000,
      NumberSent: 3,
      CurrencyIsoCode: "USD",
      OwnerId: "005000000000001",
      ParentId: "001000000000001",
      CampaignMemberRecordTypeId: "012000000000001",
    });
    expect(values).not.toHaveProperty("Name");
  });

  it("rejects inactive Type or Status values returned by Salesforce", async () => {
    const client = fakeClient();
    const details = campaignDetailsSchema.parse({
      type: "Retired Type",
      status: "Planned",
    });
    await expect(buildSalesforceCampaignFields(client, details)).rejects.toThrow(
      "The selected Campaign Type is not an active value in your Salesforce org.",
    );
  });

  it("rejects a field value when the Salesforce user cannot create that field", async () => {
    const client = {
      describeObject: vi.fn().mockResolvedValue({
        createable: true,
        fields: standardFields.filter((field) => field.name !== "BudgetedCost"),
      }),
      query: vi.fn(),
    } as unknown as SalesforceClient;
    const details = campaignDetailsSchema.parse({
      type: "Email",
      status: "Planned",
      budgetedCost: 100,
    });
    await expect(buildSalesforceCampaignFields(client, details)).rejects.toThrow(
      "Your Salesforce user cannot set BudgetedCost.",
    );
  });
});
