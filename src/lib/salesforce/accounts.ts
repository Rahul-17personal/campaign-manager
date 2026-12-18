import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { sfFields, soqlIn } from "@/lib/salesforce/field-map";
import type { CampaignFilters } from "@/lib/campaigns/filter-schema";

export type ContactSearchRecord = SfRecord & {
  AccountId?: string | null;
  Name?: string;
  FirstName?: string;
  LastName?: string;
  Email?: string;
  Phone?: string;
  MobilePhone?: string;
  Title?: string;
  HasOptedOutOfEmail?: boolean;
  DoNotCall?: boolean;
  Account?: {
    [key: string]: unknown;
    Id?: string;
    Name?: string;
    Industry?: string;
    BillingCountry?: string;
    BillingState?: string;
  } | null;
};

const FIELD = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;
function field(name: string) {
  if (!FIELD.test(name)) throw new Error("Unsafe Salesforce field mapping.");
  return name;
}

export function buildAccountFilterWhere(filters: CampaignFilters, warnings: string[] = []) {
  const a = sfFields.account;
  const clauses: string[] = [];

  if (filters.team) {
    if (a.team) clauses.push(`${field(a.team)} = ${soqlIn([filters.team])}`);
    else warnings.push("Sales team filter was not applied because SF_ACCOUNT_TEAM_FIELD is not configured.");
  }

  if (filters.campaignType) {
    if (a.campaignType) clauses.push(`${field(a.campaignType)} = ${soqlIn([filters.campaignType])}`);
    else warnings.push("Campaign type filter was not applied because SF_ACCOUNT_CAMPAIGN_TYPE_FIELD is not configured.");
  }

  if (filters.industries.length) {
    clauses.push(`${field(a.industry)} IN ${soqlIn(filters.industries)}`);
  }

  const countries = [...new Set([...filters.regions, ...filters.countries])];
  if (countries.length) clauses.push(`${field(a.region)} IN ${soqlIn(countries)}`);
  if (filters.states.length) clauses.push(`${field(a.state)} IN ${soqlIn(filters.states)}`);
  if (filters.timeZones.length) clauses.push(`${field(a.timeZone)} IN ${soqlIn(filters.timeZones)}`);
  if (filters.hqRegions.length) clauses.push(`${field(a.hqRegion)} IN ${soqlIn(filters.hqRegions)}`);

  return clauses.length ? clauses.join(" AND ") : "";
}

export async function prepareContactSearch(client: SalesforceClient, filters: CampaignFilters) {
  const contactFields = sfFields.contact;
  const contactDescribe = await client.describeObject("Contact");
  const available = new Set(contactDescribe.fields.map((item) => item.name));

  const required = [
    contactFields.account,
    contactFields.email,
    contactFields.phone,
    contactFields.firstName,
    contactFields.lastName,
    contactFields.name,
  ];
  const missingRequired = required.filter((name) => !available.has(name));
  if (missingRequired.length) {
    throw new Error(
      `Your Salesforce user cannot query these Contact fields: ${missingRequired.join(", ")}. Check the API names and field-level security in Setup → Object Manager → Contact → Fields & Relationships.`,
    );
  }

  const warnings: string[] = [];
  const optOutField = available.has(contactFields.optOut) ? contactFields.optOut : null;
  const doNotCallField = available.has(contactFields.doNotCall) ? contactFields.doNotCall : null;
  const mobilePhoneField = available.has(contactFields.mobilePhone) ? contactFields.mobilePhone : null;
  const titleField = available.has(contactFields.title) ? contactFields.title : null;

  if (!mobilePhoneField) {
    warnings.push(`Contact mobile phone field "${contactFields.mobilePhone}" is not available to this Salesforce user. Calling eligibility will exclude Contacts until MobilePhone is accessible.`);
  }

  if (!optOutField) {
    warnings.push(
      `Contact email opt-out field "${contactFields.optOut}" is not available to this Salesforce user. Email eligibility cannot be verified until the field is accessible.`,
    );
  }
  if (!doNotCallField) {
    warnings.push(
      `Contact Do Not Call field "${contactFields.doNotCall}" is not available to this Salesforce user. Calling eligibility cannot be verified until the field is accessible.`,
    );
  }

  const accountWhere = buildAccountFilterWhere(filters, warnings);
  const select = [
    "Id",
    field(contactFields.account),
    field(contactFields.email),
    field(contactFields.phone),
    ...(mobilePhoneField ? [field(mobilePhoneField)] : []),
    field(contactFields.firstName),
    field(contactFields.lastName),
    field(contactFields.name),
    ...(titleField ? [field(titleField)] : []),
    ...(optOutField ? [field(optOutField)] : []),
    ...(doNotCallField ? [field(doNotCallField)] : []),
    "Account.Id",
    "Account.Name",
    `Account.${field(sfFields.account.industry)}`,
    `Account.${field(sfFields.account.region)}`,
    `Account.${field(sfFields.account.state)}`,
    `Account.${field(sfFields.account.timeZone)}`,
    `Account.${field(sfFields.account.hqRegion)}`,
  ];

  // With no Account filters, search the Contact object directly. This includes
  // Contacts that have no parent Account and avoids silently narrowing the audience.
  // When Account filters exist, apply them through the parent Account semi-join.
  const accountConstraint = accountWhere
    ? `WHERE ${field(contactFields.account)} IN (SELECT Id FROM Account WHERE ${accountWhere})`
    : "";

  const soql = `SELECT ${[...new Set(select)].join(", ")}
    FROM Contact
    ${accountConstraint}
    ORDER BY Name, Id`;

  // Count distinct parent Accounts across the entire matching Contact population,
  // not just the first page currently loaded into the browser.
  const accountCountSoql = `SELECT COUNT_DISTINCT(${field(contactFields.account)}) accountCount
    FROM Contact${accountWhere ? ` WHERE ${field(contactFields.account)} IN (SELECT Id FROM Account WHERE ${accountWhere})` : ""}`;

  return {
    soql,
    accountCountSoql,
    warnings,
    fields: {
      account: contactFields.account,
      email: contactFields.email,
      phone: contactFields.phone,
      mobilePhone: mobilePhoneField,
      firstName: contactFields.firstName,
      lastName: contactFields.lastName,
      name: contactFields.name,
      optOut: optOutField,
      doNotCall: doNotCallField,
      title: titleField,
      accountIndustry: sfFields.account.industry,
      accountRegion: sfFields.account.region,
      accountState: sfFields.account.state,
      accountTimeZone: sfFields.account.timeZone,
      accountHqRegion: sfFields.account.hqRegion,
    },
  };
}

export function mapContactSearchRecords(
  records: ContactSearchRecord[],
  fields: Awaited<ReturnType<typeof prepareContactSearch>>["fields"],
) {
  const accountMap = new Map<string, {
    id: string; name: string; industry: string; region: string; state: string; timeZone: string; hqRegion: string; contacts: Array<Record<string, unknown>>;
  }>();

  const contacts = records.map((contact) => {
    const accountId = String(contact[fields.account] ?? contact.AccountId ?? "");
    const parent = contact.Account ?? {};
    const account = {
      id: accountId,
      name: String(parent.Name ?? ""),
      industry: String(parent[fields.accountIndustry] ?? parent.Industry ?? ""),
      region: String(parent[fields.accountRegion] ?? ""),
      state: String(parent[fields.accountState] ?? ""),
      timeZone: String(parent[fields.accountTimeZone] ?? ""),
      hqRegion: String(parent[fields.accountHqRegion] ?? ""),
      contacts: [] as Array<Record<string, unknown>>,
    };
    if (accountId && !accountMap.has(accountId)) accountMap.set(accountId, account);

    const mapped = {
      id: contact.Id,
      accountId,
      name: String(contact[fields.name] ?? contact.Name ?? ""),
      firstName: String(contact[fields.firstName] ?? contact.FirstName ?? ""),
      lastName: String(contact[fields.lastName] ?? contact.LastName ?? ""),
      email: String(contact[fields.email] ?? contact.Email ?? ""),
      phone: String(contact[fields.phone] ?? contact.Phone ?? ""),
      mobilePhone: fields.mobilePhone ? String(contact[fields.mobilePhone] ?? contact.MobilePhone ?? "") : "",
      title: fields.title ? String(contact[fields.title] ?? "") : "",
      hasOptedOutOfEmail: fields.optOut ? Boolean(contact[fields.optOut]) : false,
      doNotCall: fields.doNotCall ? Boolean(contact[fields.doNotCall]) : false,
    };
    if (accountId) accountMap.get(accountId)?.contacts.push(mapped);
    return mapped;
  });

  return { accounts: [...accountMap.values()], contacts };
}
