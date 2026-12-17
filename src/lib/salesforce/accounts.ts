import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { sfFields, soqlIn } from "@/lib/salesforce/field-map";
import type { CampaignFilters } from "@/lib/campaigns/filter-schema";

type AccountRecord = SfRecord & { Name: string; [key: string]: unknown };
type ContactRecord = SfRecord & { [key: string]: unknown };

const FIELD = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;
function field(name: string) {
  if (!FIELD.test(name)) throw new Error("Unsafe Salesforce field mapping.");
  return name;
}

function buildAccountSoql(filters: CampaignFilters, offset: number) {
  const a = sfFields.account;
  const select = ["Id", "Name", a.industry, a.region, a.state, a.owner];
  if (a.team) select.push(a.team);
  if (a.campaignType) select.push(a.campaignType);
  const clauses: string[] = [];
  if (filters.team && a.team) clauses.push(`${field(a.team)} = ${soqlIn([filters.team])}`);
  if (filters.campaignType && a.campaignType) clauses.push(`${field(a.campaignType)} = ${soqlIn([filters.campaignType])}`);
  if (filters.industries.length) clauses.push(`${field(a.industry)} IN ${soqlIn(filters.industries)}`);
  if (filters.regions.length) {
    const countries = filters.regions.filter((value) => value.length > 2);
    const states = filters.regions.filter((value) => value.length <= 2);
    const parts: string[] = [];
    if (countries.length) parts.push(`${field(a.region)} IN ${soqlIn(countries)}`);
    if (states.length) parts.push(`${field(a.state)} IN ${soqlIn(states)}`);
    if (parts.length) clauses.push("(" + parts.join(" OR ") + ")");
  }
  return `SELECT ${[...new Set(select)].join(", ")} FROM Account${clauses.length ? " WHERE " + clauses.join(" AND ") : ""} ORDER BY Name LIMIT 100 OFFSET ${offset}`;
}

export async function findAccounts(client: SalesforceClient, filters: CampaignFilters, offset = 0) {
  const accountFields = sfFields.account;
  const contactFields = sfFields.contact;
  const accounts = await client.query<AccountRecord>(buildAccountSoql(filters, offset));
  const ids = accounts.records.map((item) => item.Id);
  if (!ids.length) {
    return { accounts: [], totalSize: accounts.totalSize, offset, nextOffset: null as number | null, warnings: [] as string[] };
  }

  // Salesforce orgs can customize field visibility and available fields. Discover
  // Contact fields for the current user instead of assuming every org exposes the
  // standard email-opt-out / do-not-call fields.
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
  const titleField = available.has(contactFields.title) ? contactFields.title : null;

  if (!optOutField) {
    warnings.push(
      `Contact email opt-out field "${contactFields.optOut}" is not available to this Salesforce user. Search will continue, but opt-out status cannot be verified until SF_CONTACT_OPT_OUT_FIELD is mapped to an accessible field API name.`,
    );
  }
  if (!doNotCallField) {
    warnings.push(
      `Contact Do Not Call field "${contactFields.doNotCall}" is not available to this Salesforce user. Search will continue, but Do Not Call status cannot be verified until SF_CONTACT_DO_NOT_CALL_FIELD is mapped to an accessible field API name.`,
    );
  }

  const select = [
    "Id",
    contactFields.account,
    contactFields.email,
    contactFields.phone,
    contactFields.firstName,
    contactFields.lastName,
    contactFields.name,
    ...(titleField ? [titleField] : []),
    ...(optOutField ? [optOutField] : []),
    ...(doNotCallField ? [doNotCallField] : []),
  ];

  const contacts = await client.queryAllPages<ContactRecord>(
    `SELECT ${[...new Set(select)].join(", ")} FROM Contact WHERE ${contactFields.account} IN ${soqlIn(ids)} ORDER BY Name LIMIT 5000`,
    5000,
  );
  const byAccount = new Map<string, ContactRecord[]>();
  for (const contact of contacts) {
    const accountId = String(contact[contactFields.account] ?? "");
    const group = byAccount.get(accountId) ?? [];
    group.push(contact);
    byAccount.set(accountId, group);
  }

  const mapped = accounts.records.map((account) => ({
    id: account.Id,
    name: account.Name,
    industry: String(account[accountFields.industry] ?? ""),
    region: String(account[accountFields.region] ?? ""),
    state: String(account[accountFields.state] ?? ""),
    contacts: (byAccount.get(account.Id) ?? []).map((contact) => ({
      id: contact.Id,
      accountId: String(contact[contactFields.account] ?? ""),
      name: String(contact[contactFields.name] ?? ""),
      firstName: String(contact[contactFields.firstName] ?? ""),
      lastName: String(contact[contactFields.lastName] ?? ""),
      email: String(contact[contactFields.email] ?? ""),
      phone: String(contact[contactFields.phone] ?? ""),
      title: titleField ? String(contact[titleField] ?? "") : "",
      hasOptedOutOfEmail: optOutField ? Boolean(contact[optOutField]) : false,
      doNotCall: doNotCallField ? Boolean(contact[doNotCallField]) : false,
    })),
  }));

  return {
    accounts: mapped,
    totalSize: accounts.totalSize,
    offset,
    nextOffset: accounts.totalSize > offset + accounts.records.length ? offset + accounts.records.length : null,
    warnings,
  };
}
