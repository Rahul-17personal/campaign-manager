import { NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const FIELD_LABELS: Record<string, string> = {
  Name: "Campaign Name",
  OwnerId: "Campaign Owner",
  Type: "Type",
  Status: "Status",
  IsActive: "Active",
  StartDate: "Start Date",
  EndDate: "End Date",
  Description: "Description",
  ParentId: "Parent Campaign",
  CampaignMemberRecordTypeId: "Campaign Member Type",
  CurrencyIsoCode: "Campaign Currency",
  BudgetedCost: "Budgeted Cost in Campaign",
  ActualCost: "Actual Cost in Campaign",
  ExpectedResponse: "Expected Response (%)",
  ExpectedRevenue: "Expected Revenue in Campaign",
  NumberSent: "Num Sent in Campaign",
};

export async function GET(request: Request) {
  const auth = await apiUser(request, "campaign-metadata");
  if (auth.response || !auth.user) return auth.response;

  try {
    const client = await SalesforceClient.forUser(auth.user.id);
    const describe = await client.describeObject("Campaign");
    const availableFields = new Map(describe.fields.map((field) => [field.name, field]));

    const fields = Object.fromEntries(
      Object.entries(FIELD_LABELS).map(([apiName, label]) => {
        const field = availableFields.get(apiName);
        return [apiName, {
          label,
          available: Boolean(field?.createable),
          type: field?.type ?? null,
          required: Boolean(field && field.createable && field.nillable === false && apiName !== "Name"),
          picklistValues: (field?.picklistValues ?? [])
            .filter((value) => value.active)
            .map((value) => ({ label: value.label, value: value.value })),
        }];
      }),
    );

    let parentCampaigns: Array<{ id: string; name: string }> = [];
    if (availableFields.get("ParentId")?.createable) {
      try {
        const result = await client.query<SfRecord>(
          "SELECT Id, Name FROM Campaign ORDER BY Name LIMIT 200",
        );
        parentCampaigns = result.records
          .filter((record) => typeof record.Id === "string" && typeof record.Name === "string")
          .map((record) => ({ id: String(record.Id), name: String(record.Name) }));
      } catch {
        // Parent Campaign is optional; keep the rest of the metadata usable.
      }
    }

    let campaignOwners: Array<{ id: string; name: string }> = [{
      id: auth.user.salesforceUserId,
      name: auth.user.salesforceUsername ?? auth.user.salesforceUserId,
    }];
    if (availableFields.get("OwnerId")?.createable) {
      try {
        const result = await client.query<SfRecord>(
          "SELECT Id, Name FROM User WHERE IsActive = true ORDER BY Name LIMIT 200",
        );
        const availableOwners = result.records
          .filter((record) => typeof record.Id === "string" && typeof record.Name === "string")
          .map((record) => ({ id: String(record.Id), name: String(record.Name) }));
        if (availableOwners.length) {
          campaignOwners = availableOwners.some((owner) => owner.id === auth.user.salesforceUserId)
            ? availableOwners
            : [{ id: auth.user.salesforceUserId, name: auth.user.salesforceUsername ?? auth.user.salesforceUserId }, ...availableOwners];
        }
      } catch {
        // The current authenticated owner remains available as the safe default.
      }
    }

    let campaignMemberRecordTypes: Array<{ id: string; name: string }> = [];
    if (availableFields.get("CampaignMemberRecordTypeId")?.createable) {
      try {
        const result = await client.query<SfRecord>(
          "SELECT Id, Name FROM RecordType WHERE SobjectType = 'CampaignMember' AND IsActive = true ORDER BY Name LIMIT 100",
        );
        campaignMemberRecordTypes = result.records
          .filter((record) => typeof record.Id === "string" && typeof record.Name === "string")
          .map((record) => ({ id: String(record.Id), name: String(record.Name) }));
      } catch {
        // Campaign Member Type is optional; keep the rest of the metadata usable.
      }
    }

    return NextResponse.json({
      objectCreateable: Boolean(describe.createable),
      fields,
      parentCampaigns,
      campaignOwners,
      campaignMemberRecordTypes,
      campaignOwner: auth.user.salesforceUsername ?? auth.user.salesforceUserId,
      campaignOwnerId: auth.user.salesforceUserId,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to read Salesforce Campaign metadata.";
    log("error", "Campaign metadata retrieval failed", { error: message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
