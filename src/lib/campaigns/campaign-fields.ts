import { z } from "zod";
import { SalesforceClient } from "@/lib/salesforce/client";
import { soqlLiteral } from "@/lib/salesforce/field-map";

const optionalDate = z.union([
  z.literal(""),
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD for dates."),
]).optional().transform((value) => value || undefined);

const optionalText = z.string().trim().max(32000).optional().transform((value) => value || undefined);
const optionalNumber = z.union([z.number().finite().nonnegative(), z.null()]).optional().transform((value) => value ?? undefined);

export const campaignDetailsSchema = z.object({
  type: z.string().trim().min(1, "Select a Campaign Type."),
  status: z.string().trim().min(1, "Select a Campaign Status."),
  isActive: z.boolean().default(true),
  startDate: optionalDate,
  endDate: optionalDate,
  description: optionalText,
  ownerId: z.union([
    z.literal(""),
    z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/),
  ]).optional().transform((value) => value || undefined),
  parentId: z.union([
    z.literal(""),
    z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/),
  ]).optional().transform((value) => value || undefined),
  campaignMemberRecordTypeId: z.union([
    z.literal(""),
    z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/),
  ]).optional().transform((value) => value || undefined),
  currencyIsoCode: z.string().trim().optional().transform((value) => value || undefined),
  budgetedCost: optionalNumber,
  actualCost: optionalNumber,
  expectedResponse: z.union([z.number().finite().min(0).max(100), z.null()]).optional().transform((value) => value ?? undefined),
  expectedRevenue: optionalNumber,
  numSent: z.union([z.number().int().nonnegative(), z.null()]).optional().transform((value) => value ?? undefined),
}).superRefine((value, context) => {
  if (value.startDate && value.endDate && value.startDate > value.endDate) {
    context.addIssue({
      code: "custom",
      path: ["endDate"],
      message: "End Date must be on or after Start Date.",
    });
  }
});

export type CampaignDetailsInput = z.infer<typeof campaignDetailsSchema>;

type DescribeField = {
  name: string;
  createable?: boolean;
  picklistValues?: Array<{ active: boolean; value: string }>;
};

const API_FIELDS: Record<keyof Omit<CampaignDetailsInput, "isActive"> | "isActive", string> = {
  type: "Type",
  status: "Status",
  ownerId: "OwnerId",
  isActive: "IsActive",
  startDate: "StartDate",
  endDate: "EndDate",
  description: "Description",
  parentId: "ParentId",
  campaignMemberRecordTypeId: "CampaignMemberRecordTypeId",
  currencyIsoCode: "CurrencyIsoCode",
  budgetedCost: "BudgetedCost",
  actualCost: "ActualCost",
  expectedResponse: "ExpectedResponse",
  expectedRevenue: "ExpectedRevenue",
  numSent: "NumberSent",
};

export async function buildSalesforceCampaignFields(
  client: SalesforceClient,
  details: CampaignDetailsInput,
): Promise<Record<string, unknown>> {
  const describe = await client.describeObject("Campaign");
  if (!describe.createable) {
    throw new Error("Your Salesforce user cannot create Campaign records.");
  }
  const fields = new Map(describe.fields.map((field) => [field.name, field as DescribeField]));

  const required = ["Name", "Type", "Status", "IsActive"];
  const missingRequired = required.filter((field) => !fields.get(field)?.createable);
  if (missingRequired.length) {
    throw new Error("Campaign fields are not createable for this Salesforce user: " + missingRequired.join(", "));
  }

  const values: Record<string, unknown> = {
    Type: details.type,
    Status: details.status,
    IsActive: details.isActive,
  };

  const supplied: Array<[keyof typeof API_FIELDS, unknown]> = [
    ["ownerId", details.ownerId],
    ["startDate", details.startDate],
    ["endDate", details.endDate],
    ["description", details.description],
    ["parentId", details.parentId],
    ["campaignMemberRecordTypeId", details.campaignMemberRecordTypeId],
    ["currencyIsoCode", details.currencyIsoCode],
    ["budgetedCost", details.budgetedCost],
    ["actualCost", details.actualCost],
    ["expectedResponse", details.expectedResponse],
    ["expectedRevenue", details.expectedRevenue],
    ["numSent", details.numSent],
  ];

  for (const [key, value] of supplied) {
    if (value === undefined || value === null || value === "") continue;
    const apiName = API_FIELDS[key];
    const field = fields.get(apiName);
    if (!field?.createable) {
      throw new Error("Your Salesforce user cannot set " + apiName + ". Remove that value or ask your Salesforce administrator for create access.");
    }
    if (key === "currencyIsoCode") {
      const allowed = (field.picklistValues ?? []).filter((option) => option.active).map((option) => option.value);
      if (!allowed.includes(String(value))) throw new Error("The selected Campaign Currency is not an active Salesforce currency option.");
    }
    values[apiName] = value;
  }

  const allowedTypeValues = (fields.get("Type")?.picklistValues ?? []).filter((option) => option.active).map((option) => option.value);
  const allowedStatusValues = (fields.get("Status")?.picklistValues ?? []).filter((option) => option.active).map((option) => option.value);
  if (!allowedTypeValues.includes(details.type)) {
    throw new Error("The selected Campaign Type is not an active value in your Salesforce org.");
  }
  if (!allowedStatusValues.includes(details.status)) {
    throw new Error("The selected Campaign Status is not an active value in your Salesforce org.");
  }

  if (details.ownerId) {
    if (!fields.get("OwnerId")?.createable) {
      throw new Error("Your Salesforce user cannot assign a Campaign Owner.");
    }
    const owner = await client.query(
      "SELECT Id FROM User WHERE Id = " + soqlLiteral(details.ownerId) + " AND IsActive = true LIMIT 1",
    );
    if (!owner.records.length) throw new Error("The selected Campaign Owner is not active or available to this Salesforce user.");
    values.OwnerId = details.ownerId;
  }

  if (details.parentId) {
    if (!fields.get("ParentId")?.createable) {
      throw new Error("Your Salesforce user cannot set a Parent Campaign.");
    }
    const parent = await client.query(
      "SELECT Id FROM Campaign WHERE Id = " + soqlLiteral(details.parentId) + " LIMIT 1",
    );
    if (!parent.records.length) throw new Error("The selected Parent Campaign is not available to this Salesforce user.");
    values.ParentId = details.parentId;
  }

  if (details.campaignMemberRecordTypeId) {
    if (!fields.get("CampaignMemberRecordTypeId")?.createable) {
      throw new Error("Your Salesforce user cannot set a Campaign Member Type.");
    }
    const recordType = await client.query(
      "SELECT Id FROM RecordType WHERE Id = " + soqlLiteral(details.campaignMemberRecordTypeId)
        + " AND SobjectType = 'CampaignMember' AND IsActive = true LIMIT 1",
    );
    if (!recordType.records.length) throw new Error("The selected Campaign Member Type is not available or active.");
    values.CampaignMemberRecordTypeId = details.campaignMemberRecordTypeId;
  }

  return values;
}
