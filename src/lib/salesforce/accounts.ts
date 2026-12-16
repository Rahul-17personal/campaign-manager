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
  if (!ids.length) return { accounts: [], totalSize: accounts.totalSize, offset, nextOffset: null as number | null };
  const select = ["Id", contactFields.account, contactFields.email, contactFields.phone, contactFields.optOut,
    contactFields.doNotCall, contactFields.firstName, contactFields.lastName, contactFields.name, contactFields.title];
  const contacts = await client.queryAllPages<ContactRecord>(
    `SELECT ${[...new Set(select)].join(", ")} FROM Contact WHERE ${contactFields.account} IN ${soqlIn(ids)} ORDER BY Name LIMIT 5000`, 5000);
  const byAccount = new Map<string, ContactRecord[]>();
  for (const contact of contacts) {
    const accountId = String(contact[contactFields.account] ?? "");
    const group = byAccount.get(accountId) ?? [];
    group.push(contact);
    byAccount.set(accountId, group);
  }
  const mapped = accounts.records.map((account) => ({
    id: account.Id, name: account.Name,
    industry: String(account[accountFields.industry] ?? ""),
    region: String(account[accountFields.region] ?? ""),
    state: String(account[accountFields.state] ?? ""),
    contacts: (byAccount.get(account.Id) ?? []).map((contact) => ({
      id: contact.Id, accountId: String(contact[contactFields.account] ?? ""),
      name: String(contact[contactFields.name] ?? ""),
      firstName: String(contact[contactFields.firstName] ?? ""),
      lastName: String(contact[contactFields.lastName] ?? ""),
      email: String(contact[contactFields.email] ?? ""),
      phone: String(contact[contactFields.phone] ?? ""),
      title: String(contact[contactFields.title] ?? ""),
      hasOptedOutOfEmail: Boolean(contact[contactFields.optOut]),
      doNotCall: Boolean(contact[contactFields.doNotCall]),
    })),
  }));
  return { accounts: mapped, totalSize: accounts.totalSize, offset,
    nextOffset: accounts.totalSize > offset + accounts.records.length ? offset + accounts.records.length : null };
}