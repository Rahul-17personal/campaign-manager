import { evaluateContactEligibility } from "@/lib/campaigns/contact-eligibility";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";
import { calculateEngagement } from "@/lib/salesforce/engagement";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { sfFields, soqlIn } from "@/lib/salesforce/field-map";

export type EligibleCampaignContact = {
  salesforceContactId: string;
  salesforceAccountId: string | null;
  accountName: string | null;
  accountIndustry: string | null;
  email: string;
  phone: string | null;
  mobilePhone: string | null;
  firstName: string | null;
  lastName: string | null;
  title: string | null;
  emailEngaged: boolean;
  lastEmailActivityAt: Date | null;
  callEngaged: boolean;
  lastCallActivityAt: Date | null;
  taskEngaged: boolean;
  lastTaskActivityAt: Date | null;
};

export type ExcludedCampaignContact = {
  id: string;
  name: string;
  reasons: string[];
};

export async function validateEmailCampaignSelection(
  client: SalesforceClient,
  contactIds: string[],
  lookbackDays: number,
): Promise<{ eligibleContacts: EligibleCampaignContact[]; excluded: ExcludedCampaignContact[] }> {
  if (!contactIds.length) throw new Error("Select at least one Contact.");
  if (contactIds.length > MAX_CAMPAIGN_CONTACTS) {
    throw new Error(`A campaign batch can contain no more than ${MAX_CAMPAIGN_CONTACTS} Contacts.`);
  }
  if (new Set(contactIds).size !== contactIds.length) {
    throw new Error("Duplicate Contact IDs are not allowed.");
  }

  const fields = sfFields.contact;
  const describe = await client.describeObject("Contact");
  const available = new Set(describe.fields.map((field) => field.name));
  const requiredFields = [fields.name, fields.account, fields.email, fields.optOut];
  const missing = requiredFields.filter((field) => !available.has(field));
  if (missing.length) {
    throw new Error(`Email campaign saving is blocked because this Salesforce user cannot access: ${missing.join(", ")}.`);
  }

  const selectedRecords = new Map<string, SfRecord>();
  for (let index = 0; index < contactIds.length; index += 50) {
    const batch = contactIds.slice(index, index + 50);
    const selectedFields = [
      "Id",
      fields.name,
      fields.account,
      fields.email,
      fields.optOut,
      ...(available.has(fields.phone) ? [fields.phone] : []),
      ...(available.has(fields.mobilePhone) ? [fields.mobilePhone] : []),
      ...(available.has(fields.firstName) ? [fields.firstName] : []),
      ...(available.has(fields.lastName) ? [fields.lastName] : []),
      ...(available.has(fields.title) ? [fields.title] : []),
    ];
    const result = await client.query<SfRecord>(
      `SELECT ${[...new Set(selectedFields)].join(", ")} FROM Contact WHERE Id IN ${soqlIn(batch)}`,
    );
    for (const record of result.records) selectedRecords.set(record.Id, record);
  }

  // Capture Account context so the default email can reflect the Account's
  // current Salesforce industry rather than relying only on campaign filters.
  const accountContext = new Map<string, { name: string | null; industry: string | null }>();
  try {
    const accountDescribe = await client.describeObject("Account");
    const readableAccountFields = new Set(accountDescribe.fields.map((field) => field.name));
    const accountSelect = ["Id"];
    if (readableAccountFields.has("Name")) accountSelect.push("Name");
    if (readableAccountFields.has("Industry")) accountSelect.push("Industry");
    const accountIds = [...new Set(
      [...selectedRecords.values()]
        .map((record) => record[fields.account])
        .filter((value): value is string => typeof value === "string" && Boolean(value)),
    )];
    for (let index = 0; index < accountIds.length; index += 100) {
      const batch = accountIds.slice(index, index + 100);
      const result = await client.query<SfRecord>(
        "SELECT " + accountSelect.join(", ") + " FROM Account WHERE Id IN " + soqlIn(batch),
      );
      for (const record of result.records) {
        accountContext.set(String(record.Id), {
          name: typeof record.Name === "string" ? record.Name : null,
          industry: typeof record.Industry === "string" ? record.Industry : null,
        });
      }
    }
  } catch {
    // Account.Name/Industry are contextual enhancements; do not block an
    // otherwise eligible campaign if the Salesforce profile cannot read them.
  }

  // Keep the campaign save guard identical to the eligibility preflight:
  // Email, Call and other Task activity plus linked EmailMessage records.
  const engagement = await calculateEngagement(client, contactIds, lookbackDays);
  const eligibleContacts: EligibleCampaignContact[] = [];
  const excluded: ExcludedCampaignContact[] = [];

  for (const id of contactIds) {
    const record = selectedRecords.get(id);
    if (!record) {
      excluded.push({
        id,
        name: "Contact no longer available",
        reasons: ["Contact is no longer available to this Salesforce user."],
      });
      continue;
    }

    const activity = engagement[id];
    const evaluation = evaluateContactEligibility("email", {
      email: typeof record[fields.email] === "string" ? String(record[fields.email]) : "",
      hasOptedOutOfEmail: typeof record[fields.optOut] === "boolean"
        ? Boolean(record[fields.optOut])
        : undefined,
      engaged: Boolean(activity && (activity.emailEngaged || activity.callEngaged || activity.taskEngaged)),
      engagementWindowDays: lookbackDays,
    });

    if (!evaluation.eligible) {
      excluded.push({
        id,
        name: String(record[fields.name] ?? "Unnamed Contact"),
        reasons: evaluation.reasons,
      });
      continue;
    }

    const salesforceAccountId = typeof record[fields.account] === "string" ? String(record[fields.account]) : null;
    const account = salesforceAccountId ? accountContext.get(salesforceAccountId) : undefined;
    eligibleContacts.push({
      salesforceContactId: id,
      salesforceAccountId,
      accountName: account?.name ?? null,
      accountIndustry: account?.industry ?? null,
      email: String(record[fields.email]),
      phone: typeof record[fields.phone] === "string" ? String(record[fields.phone]) : null,
      mobilePhone: typeof record[fields.mobilePhone] === "string" ? String(record[fields.mobilePhone]) : null,
      firstName: typeof record[fields.firstName] === "string" ? String(record[fields.firstName]) : null,
      lastName: typeof record[fields.lastName] === "string" ? String(record[fields.lastName]) : null,
      title: typeof record[fields.title] === "string" ? String(record[fields.title]) : null,
      emailEngaged: Boolean(activity?.emailEngaged),
      lastEmailActivityAt: activity?.lastEmailAt ? new Date(activity.lastEmailAt) : null,
      callEngaged: Boolean(activity?.callEngaged),
      lastCallActivityAt: activity?.lastCallAt ? new Date(activity.lastCallAt) : null,
      taskEngaged: Boolean(activity?.taskEngaged),
      lastTaskActivityAt: activity?.lastTaskAt ? new Date(activity.lastTaskAt) : null,
    });
  }

  return { eligibleContacts, excluded };
}
