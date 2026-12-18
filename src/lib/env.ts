import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOCAL_AUTH_MODE: z.enum(["database", "memory"]).optional(),
  APP_URL: z.string().url().default("http://localhost:3000"),
  AUTH_SESSION_SECRET: z.string().default(""),
  TOKEN_ENCRYPTION_KEY: z.string().default(""),
  DATABASE_URL: z.string().default(""),
  APP_TIMEZONE: z.string().default("Asia/Kolkata"),
  SALESFORCE_CLIENT_ID: z.string().optional().default(""),
  SALESFORCE_CLIENT_SECRET: z.string().optional().default(""),
  SALESFORCE_REDIRECT_URI: z.string().url().default("http://localhost:3000/api/auth/salesforce/callback"),
  SALESFORCE_LOGIN_URL: z.string().url().default("https://login.salesforce.com"),
  SALESFORCE_API_VERSION: z.string().default("v65.0"),
  SALESFORCE_SCOPES: z.string().default("api refresh_token"),
  SF_ACCOUNT_TEAM_FIELD: z.string().optional().default(""),
  SF_ACCOUNT_CAMPAIGN_TYPE_FIELD: z.string().optional().default(""),
  SF_ACCOUNT_INDUSTRY_FIELD: z.string().default("Industry"),
  SF_ACCOUNT_REGION_MODE: z.enum(["country", "state", "either"]).default("country"),
  SF_ACCOUNT_REGION_FIELD: z.string().default("Country__c"),
  SF_ACCOUNT_STATE_FIELD: z.string().default("State__c"),
  SF_ACCOUNT_TIME_ZONE_FIELD: z.string().default("Time_zone__c"),
  SF_ACCOUNT_HQ_REGION_FIELD: z.string().default("Account_HQ_Region_c__c"),
  SF_ACCOUNT_OWNER_FIELD: z.string().default("OwnerId"),
  SF_CONTACT_ACCOUNT_FIELD: z.string().default("AccountId"),
  SF_CONTACT_EMAIL_FIELD: z.string().default("Email"),
  SF_CONTACT_PHONE_FIELD: z.string().default("Phone"),
  SF_CONTACT_OPT_OUT_FIELD: z.string().default("HasOptedOutOfEmail"),
  SF_CONTACT_DO_NOT_CALL_FIELD: z.string().default("DoNotCall"),
  SF_CONTACT_FIRST_NAME_FIELD: z.string().default("FirstName"),
  SF_CONTACT_LAST_NAME_FIELD: z.string().default("LastName"),
  SF_CONTACT_NAME_FIELD: z.string().default("Name"),
  SF_CONTACT_TITLE_FIELD: z.string().default("Title"),
  MICROSOFT_CLIENT_ID: z.string().optional().default(""),
  MICROSOFT_CLIENT_SECRET: z.string().optional().default(""),
  MICROSOFT_TENANT_ID: z.string().default("common"),
  MICROSOFT_REDIRECT_URI: z.string().url().default("http://localhost:3000/api/auth/microsoft/callback"),
  MICROSOFT_SCOPES: z.string().default("openid profile offline_access User.Read Mail.Send"),
  ANTHROPIC_API_KEY: z.string().optional().default(""),
  ANTHROPIC_MODEL: z.string().default("claude-sonnet-4-5"),
  ORUM_ENABLED: z.string().default("false"),
  ORUM_API_BASE_URL: z.string().optional().default(""),
  ORUM_API_KEY: z.string().optional().default(""),
  REPLY_IO_ENABLED: z.string().default("false"),
  REPLY_IO_API_BASE_URL: z.string().optional().default(""),
  REPLY_IO_API_KEY: z.string().optional().default(""),
  EMAIL_DAILY_LIMIT: z.coerce.number().int().positive().default(50),
  EMAIL_BATCH_LIMIT: z.coerce.number().int().positive().default(50),
  RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(60),
  LOG_LEVEL: z.string().default("info"),
});

const parsed = schema.parse(process.env);

// Local development defaults to an in-memory Salesforce user store so the app can
// be exercised without installing PostgreSQL. Production always defaults to DB.
export const env = {
  ...parsed,
  LOCAL_AUTH_MODE: parsed.LOCAL_AUTH_MODE ?? (parsed.NODE_ENV === "development" ? "memory" : "database"),
};

if (env.NODE_ENV === "production" && env.LOCAL_AUTH_MODE === "memory") {
  throw new Error("LOCAL_AUTH_MODE=memory is only allowed in development.");
}