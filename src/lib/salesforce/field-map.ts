import { env } from "@/lib/env";

const API_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;

function checked(name: string, fallback: string): string {
  const value = name || fallback;
  if (!API_NAME.test(value)) throw new Error("Invalid Salesforce field API name in server configuration.");
  return value;
}

export const sfFields = {
  account: {
    id: "Id", name: "Name",
    team: env.SF_ACCOUNT_TEAM_FIELD ? checked(env.SF_ACCOUNT_TEAM_FIELD, "") : null,
    campaignType: env.SF_ACCOUNT_CAMPAIGN_TYPE_FIELD ? checked(env.SF_ACCOUNT_CAMPAIGN_TYPE_FIELD, "") : null,
    industry: checked(env.SF_ACCOUNT_INDUSTRY_FIELD, "Industry"),
    region: checked(env.SF_ACCOUNT_REGION_FIELD, "Country__c"),
    state: checked(env.SF_ACCOUNT_STATE_FIELD, "State__c"),
    timeZone: checked(env.SF_ACCOUNT_TIME_ZONE_FIELD, "Time_zone__c"),
    hqRegion: checked(env.SF_ACCOUNT_HQ_REGION_FIELD, "Account_HQ_Region_c__c"),
    owner: checked(env.SF_ACCOUNT_OWNER_FIELD, "OwnerId"),
  },
  contact: {
    id: "Id", account: checked(env.SF_CONTACT_ACCOUNT_FIELD, "AccountId"),
    email: checked(env.SF_CONTACT_EMAIL_FIELD, "Email"),
    phone: checked(env.SF_CONTACT_PHONE_FIELD, "Phone"),
    mobilePhone: checked(env.SF_CONTACT_MOBILE_PHONE_FIELD, "MobilePhone"),
    optOut: checked(env.SF_CONTACT_OPT_OUT_FIELD, "HasOptedOutOfEmail"),
    doNotCall: checked(env.SF_CONTACT_DO_NOT_CALL_FIELD, "DoNotCall"),
    firstName: checked(env.SF_CONTACT_FIRST_NAME_FIELD, "FirstName"),
    lastName: checked(env.SF_CONTACT_LAST_NAME_FIELD, "LastName"),
    name: checked(env.SF_CONTACT_NAME_FIELD, "Name"),
    title: checked(env.SF_CONTACT_TITLE_FIELD, "Title"),
  },
} as const;

export function soqlLiteral(value: string): string {
  return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

export function soqlIn(values: string[]): string {
  return values.length ? "(" + values.map(soqlLiteral).join(",") + ")" : "(null)";
}
