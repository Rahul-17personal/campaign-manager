# Campaign Manager

A Salesforce-permission-aware campaign discovery workspace built with Next.js and TypeScript. Local campaigns are persisted to a Git-ignored JSON file; Salesforce remains the CRM system used for discovery and explicit Campaign/Campaign Member sync.

## Project structure

```text
src/
  app/
    api/auth/salesforce/       # Salesforce OAuth + PKCE callback
    api/campaigns/parse/       # Claude prompt extraction (strict JSON)
    api/accounts/              # Salesforce account/contact search
    dashboard/                 # Authenticated workspace
  components/
    campaign-workspace.tsx     # Discovery UI
  lib/
    auth/                      # Signed session + user guard
    ai/                        # Claude prompt parser
    campaigns/                 # Validated filter schema
    salesforce/                # REST client, field map, queries, engagement
    security/                  # Token encryption + rate limiter
prisma/
  schema.prisma                # User, Campaign, CampaignContact, EmailSendLog, AuditLog
```

## Current implementation

- Salesforce Web Server OAuth authorization-code flow with PKCE S256, state validation, an HTTP-only signed session cookie, and per-user Salesforce identity.
- Access and refresh tokens encrypted with AES-256-GCM before storage.
- Every discovery API request uses the signed-in user's Salesforce token, so Salesforce object/field access is respected.
- Natural-language campaign intent can be parsed by Claude into a Zod-validated object. Claude never generates SOQL.
- Query field names come from server-side environment field mappings and are checked against a Salesforce API-name allowlist. Values are escaped before SOQL serialization.
- Accounts and Contacts are returned from Salesforce in pages, with contact engagement calculated from Tasks and EmailMessage over a configurable lookback.
- Email opt-out and Do Not Call flags are shown and counted. The UI includes engagement tabs and manual filters.
- Local email campaign batches (maximum 50 Contacts) are saved in `.local-data/campaigns.json`; no local database is required.

## Salesforce field mappings to confirm

The defaults are standard Salesforce fields. Configure custom mappings in `.env` only after checking the API names in your org.

| Purpose | Default API field | Configuration |
|---|---|---|
| Account team | Not configured | `SF_ACCOUNT_TEAM_FIELD` |
| Account campaign type | Not configured | `SF_ACCOUNT_CAMPAIGN_TYPE_FIELD` |
| Account industry | `Industry` | `SF_ACCOUNT_INDUSTRY_FIELD` |
| Account country | `Country__c` | `SF_ACCOUNT_REGION_FIELD` |
| Account state | `State__c` | `SF_ACCOUNT_STATE_FIELD` |
| Account time zone | `Time_zone__c` | `SF_ACCOUNT_TIME_ZONE_FIELD` |
| Account HQ region | `Account_HQ_Region_c__c` | `SF_ACCOUNT_HQ_REGION_FIELD` |
| Account owner | `OwnerId` | `SF_ACCOUNT_OWNER_FIELD` |
| Contact parent Account | `AccountId` | `SF_CONTACT_ACCOUNT_FIELD` |
| Contact email / phone | `Email` / `Phone` | `SF_CONTACT_EMAIL_FIELD` / `SF_CONTACT_PHONE_FIELD` |
| Email opt-out / Do Not Call | `HasOptedOutOfEmail` / `DoNotCall` | `SF_CONTACT_OPT_OUT_FIELD` / `SF_CONTACT_DO_NOT_CALL_FIELD` |

Country, state, time zone and Account HQ region are independent exact-match Account filters. Enter one or more values in each field, separated by commas. Filters across fields are combined with AND; multiple values within the same field are combined with IN (OR). Team and campaign type filters are intentionally not applied if their field mapping is unset.

## Prerequisites

- Node.js 20.9+
- A Salesforce Connected App / External Client App configured for OAuth Web Server flow and PKCE.
- Anthropic API key for natural-language parsing (optional; filters can be edited manually).

## Local preview without PostgreSQL

For a local Salesforce login and discovery test without installing Docker or PostgreSQL, run Next.js in development mode and use the in-memory auth store:

```dotenv
LOCAL_AUTH_MODE=memory
```

In development this is also the default when `LOCAL_AUTH_MODE` is omitted. The authenticated Salesforce user and encrypted tokens are held only in the running Node.js process. Restarting the dev server clears the user session, so sign in again. Do not use memory mode in production; the app explicitly rejects it when `NODE_ENV=production`. Saved campaign batches persist separately in the local `.local-data/campaigns.json` file.

Required local values for the Salesforce callback are `AUTH_SESSION_SECRET` (at least 32 characters), a 32-byte `TOKEN_ENCRYPTION_KEY` (base64 or raw bytes), Salesforce OAuth client ID, callback URL, and My Domain login URL. No `DATABASE_URL` is required.

## Local setup (no Docker or database)

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy the environment template:

   ```powershell
   Copy-Item .env.example .env
   ```

3. Configure Salesforce OAuth and the local session secrets in `.env`. Generate two separate secrets:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   Put the base64 output in `TOKEN_ENCRYPTION_KEY` and the hex output in `AUTH_SESSION_SECRET`. Set the Salesforce client ID, redirect URI, and login URL. Never commit the real `.env`.

4. Keep `LOCAL_AUTH_MODE=memory`. The local campaign store defaults to `.local-data/campaigns.json`; optionally change `CAMPAIGN_DATA_DIR` to another writable folder. This directory is excluded from Git.

5. Start Next.js:

   ```powershell
   npm run dev
   ```

6. Open http://localhost:3000 and choose **Continue with Salesforce**.

No Docker, PostgreSQL, SQLite, `DATABASE_URL`, or Prisma migration commands are needed for this local workflow. Campaign drafts persist across app restarts in the local JSON file. Salesforce API calls happen only when you use Salesforce-backed discovery or explicitly choose **Sync to Salesforce**.

## Salesforce Connected App setup

In Salesforce Setup, create or configure a Connected App / External Client App with OAuth enabled.

- Enable OAuth Web Server flow / Authorization Code grant.
- Enable PKCE (S256) and require the verifier for the authorization-code exchange.
- Add the exact callback URL above.
- Add API access and refresh-token/offline access scopes. The default is `api refresh_token openid profile email`; adjust to org policy.
- Use the Connected App client ID as `SALESFORCE_CLIENT_ID`.
- Set a client secret only if your app is configured to require it; PKCE is still used.
- Use `https://login.salesforce.com` for production or `https://test.salesforce.com` for a sandbox.
- Ensure users have relevant Account, Contact, Task, and EmailMessage permissions and field-level security.

The integration deliberately does not use a shared Salesforce integration user: calls execute with each user's OAuth access token.

## Claude setup

Set `ANTHROPIC_API_KEY` and optionally `ANTHROPIC_MODEL`. The key is read only by server-side code. Claude is asked for the filter schema only; Zod validates the result. The SOQL builder is separate.

## Account-stage KPI cards

The matching-Account stage keeps the seven audience KPI cards visible above the Account selection table. Account count comes from Salesforce's total Account query size. Contact count comes from a Contact count query whose parent-Account semi-join uses the exact same Account filters. Engagement, email, call, and other-task KPIs are calculated over that full Contact audience by the background metrics job, not only the first 10 Accounts shown in the table. The Account query locator pages 10 Account rows at a time; subsequent pages reuse the original metrics job and return per-Account counts from its completed breakdown.

## Two-stage Account-first discovery

The discovery workspace has two selection stages:

1. **Matching Accounts:** `GET /api/accounts/overview` runs the validated Account filters against the signed-in Salesforce user's visible Accounts. It returns 100 Accounts per page and displays the overall matching Account count, so audiences such as 44 Accounts are shown together without an extra click. A background analytics job processes all Contacts belonging to every matching Account and fills in per-Account total, engaged, and not-engaged Contact counts. Load more advances the Account query locator by another 100 Accounts.
2. **Account list filters:** the Account stage provides name/industry/region search, minimum and maximum Contact counts, minimum and maximum engaged Contact counts, minimum and maximum not-engaged Contact counts, and sorting by name or each of those three counts. Count filters become active after full-audience analytics completes. The filters operate on the loaded Account rows; for result sets over 100 Accounts, load more before filtering the remaining pages. Selection is retained when the visible list is filtered, and the header checkbox selects the currently visible filtered Accounts (subject to the 50-Account selection cap).
3. **Contacts in selected Accounts:** the user selects up to 50 Accounts and chooses Next. `GET /api/accounts?accountId=...` revalidates every Account ID using the same user's Salesforce access, then queries all Contacts attached to those Accounts. The existing full-audience engagement job calculates the selected-Account Contact totals while the contact table itself remains paginated at 100 rows.

Account overview, Contact-table, and background-metrics Salesforce query locators use separate cursor scopes and are bound to the authenticated app user. Per-Account metrics are calculated over all Contacts in each displayed Account, not only Contacts loaded into the browser table.

## Full-audience engagement KPIs

The dashboard starts a separate server-side analytics job after an audience search. It uses its own Salesforce Contact query locator, independent of the table's 100-record pagination. The job processes the complete matching Contact set in 500-Contact batches and runs grouped Task / EmailMessageRelation queries for each batch. The UI polls the authenticated job-status endpoint and displays progress; KPI cards remain in a calculating state until the entire audience is processed. Loading more table rows does not change the completed KPI totals.

Engagement definitions for the selected lookback window:

- **Email:** a Contact has a Task with `TaskSubtype = 'Email'`, or an EmailMessageRelation whose EmailMessage was created inside the lookback window.
- **Call:** a Contact has a Task with `TaskSubtype = 'Call'` created inside the lookback window.
- **Other tasks:** a Contact has a Task with another TaskSubtype (including a null subtype) created inside the lookback window.
- **Engaged:** the distinct union of Contacts in any of the three activity sets. A Contact with multiple activity types is counted once here.
- **Not engaged:** total matching Contacts minus the distinct engaged Contact count. Therefore engaged + not engaged always equals the matching Contact total.
- Email / Call / Other task category counts are non-exclusive and can overlap; they should not be added together to calculate engaged contacts.

The current background-job registry and cursor storage are in process memory for local development. This is intentionally suitable for the single-process local setup, not a multi-instance AWS deployment. Before production deployment, move job state/cursors to durable shared storage and dispatch the work through a queue/worker (for example SQS plus a persistent job store).

## Contact discovery and pagination

Audience discovery runs a Contact query whose Account relationship is filtered by the selected Account industry, region, team, and campaign type criteria. Salesforce's query response `totalSize` is used as the full matching Contact count. The UI loads the first 100 Contacts, then uses Salesforce query-locator continuation to load additional 100-contact pages without relying on SOQL `OFFSET` (which is limited for deep pagination).

Engagement counts are calculated for Contacts loaded into the current browser session; the metric notes distinguish the full matching count from activity totals among loaded Contacts. Searching in the table filters the Contacts currently loaded into the browser.

For this development version, query cursor state is kept in the running Node.js process and expires after 12 minutes. It is tied to the authenticated Salesforce user. This works for local development but must be moved to a shared cursor/session store (for example Redis) before a multi-instance or serverless AWS deployment.

## Tests

Run:

```bash
npm test
npm run typecheck
npm run lint
```

The current unit test covers Email, Call, and other Tasks, EmailMessage engagement, and empty input. Acceptance tests for the rollout:

| Test | Expected outcome |
|---|---|
| 50 emails/user/calendar day | The 51st send is refused server-side; counts are isolated per user and local calendar date. |
| 50 contacts/send | Selecting 51 contacts is rejected by the server even if the client is bypassed. |
| Engagement lookback | Only Task and EmailMessage records in the selected lookback window contribute. |
| Salesforce Campaign owner | Salesforce Campaign OwnerId equals the authenticated Salesforce User Id. |
| Salesforce permissions | A user cannot view records or fields unavailable to their Salesforce user. |
| OAuth state / PKCE | Invalid state or missing verifier fails; tokens are never exposed to browser code. |

## Phase 2A: Contact selection and channel eligibility

- Entering the Contact stage automatically selects the first 10 non-engaged Contacts in the Salesforce audience's `ORDER BY Name` order. Engagement is evaluated using the configured lookback window.
- The selection scan follows Salesforce query-locator pages until it finds 10 non-engaged Contacts or exhausts the full audience; it is not limited to the first 100 rows displayed initially.
- Users can manually select or deselect Contacts. Any manual change takes control away from the automatic default selection.
- The workspace shows the selected count and separate Email and Calling eligibility results, including excluded counts and reasons.
- `POST /api/campaigns/eligibility` rechecks selected Contact records under the signed-in Salesforce user's permissions. Email requires an address and an explicitly accessible, false email opt-out value. Calling requires a phone number and an explicitly accessible, false `DoNotCall` value. Both channels exclude Contacts with logged Email, Call, or other Task activity (including linked `EmailMessage` records) inside the selected engagement lookback window. Missing field access or unknown values fail closed.
- This phase implements selection and eligibility preflight only. Microsoft Graph sending and Orum call execution remain in their later integration phases; those execution endpoints must run the same live eligibility check immediately before performing an action.

## Phase 2: Saved campaigns and Salesforce Campaign Member sync

- A personalized email campaign batch is capped at **50 Contacts**. The limit is enforced in Contact selection, the eligibility API, campaign save, and Salesforce sync APIs.
- Saving a campaign requires the user-entered Campaign Name, Type, Status, and a fresh server-side Email eligibility recheck. The Campaign Name is written to Salesforce exactly as entered (no internal `CM-` prefix). The save form loads active Type/Status picklist values and field create permissions from the authenticated Salesforce org. It captures Active, Campaign Owner, Parent Campaign, Start/End Dates, Description, Campaign Currency, Campaign Member Type, Num Sent, Budgeted Cost, Actual Cost, Expected Response, and Expected Revenue whenever those fields are createable for the user.
- Salesforce-populated roll-up fields (Contacts, Leads, Opportunities and Responses in Campaign/Hierarchy) are not requested from the user. Campaign Owner defaults to the connected Salesforce user; a different active user can be selected when permitted.
- Campaigns and their Contact snapshots are stored in a local JSON file at `.local-data/campaigns.json`, owned by the authenticated Salesforce org/user. No Docker, PostgreSQL, SQLite, or Prisma migration is required for local development. The local file is excluded from Git because it contains Contact personal data.
- The Email campaigns page lists saved batches and displays Salesforce sync state. Start a new audience from Discover contacts.
- Salesforce sync creates/reuses a deterministic Campaign owned by the signed-in Salesforce user, then inserts missing CampaignMember records in a partial-success Composite API request. Existing Campaign Members are checked before insert and verified after insert, so retries do not intentionally create duplicate members.
- Each Contact's sync result and Salesforce CampaignMember ID are stored locally. Partial/failed batches can be retried; already-present members are recognized and retained.
- **Phase 2 does not send email.** The campaign is saved and synchronized to Salesforce only. Microsoft Graph personalized sending is Phase 3.

For local development, keep `LOCAL_AUTH_MODE=memory` in `.env` and run `npm install` followed by `npm run dev`. Saved campaigns are written to `.local-data/campaigns.json` under the project directory and survive app restarts. To move the local campaign file, set `CAMPAIGN_DATA_DIR` to another writable folder. This file-backed store is intended for one local development instance, not production or multiple concurrent app servers. Salesforce remains the external system used when you explicitly click **Sync to Salesforce**.

## Roadmap

1. **Phase 1 (complete):** Salesforce login, filters, account/contact discovery, engagement calculation.
2. **Phase 2 (implemented):** Save email campaigns (maximum 50 Contacts), sync Salesforce Campaign Members, idempotent retries and saved-campaign listing.
## Personalized email sending (local Phase 3)

- A saved campaign exposes **Send email**. The composer opens with one message per Contact, a default industry-aware first-touch draft, CC/BCC, subject, rich-text formatting, personalization tokens, preview-as-recipient, inline photos and file attachments.
- Default merge tokens are `{{firstName}}`, `{{lastName}}`, `{{fullName}}`, `{{email}}`, `{{accountName}}`, `{{industry}}`, `{{campaignName}}`, and `{{senderName}}`.
- Claude drafting uses `ANTHROPIC_API_KEY` server-side only. With no key, a generic industry-aware starter draft still loads; custom prompt-based drafting requires the key.
- Sending requires each Salesforce user to connect their own Microsoft 365 mailbox once. The app uses delegated Microsoft Graph `Mail.Send`, not SMTP or the Salesforce access token. Tokens are encrypted with `TOKEN_ENCRYPTION_KEY` and stored in the ignored local `.local-data/microsoft-mailboxes.json` file.
- The send API sends one separate message per Contact, rechecks Salesforce email opt-out and recent engagement immediately before sending, enforces the 50-Contact batch cap, and tracks accepted/failed/skipped/uncertain results locally. Uncertain responses are not automatically retried; check Outlook Sent Items first.
- Inline images and attachments use the Graph simple attachment request in this local version: maximum 8 files and 2.8 MB combined per message. Larger attachments and upload sessions are not implemented.
- Microsoft Graph returning HTTP 202 means it accepted the send request; it is not a delivery or inbox-placement confirmation.
- This is a local single-instance workflow. It does not yet implement a campaign daily sending quota, unsubscribe management/preferences, Salesforce EmailMessage/Task logging, delivery/bounce/open tracking, or scheduled sending. The Calling campaigns page remains a placeholder pending the dialer integration.

### Microsoft 365 setup

1. In Microsoft Entra admin center, register an application for your tenant. Add a **Web** redirect URI exactly matching `http://localhost:3000/api/auth/microsoft/callback`.
2. Create a client secret and copy its value immediately. Add the delegated Microsoft Graph permissions `User.Read` and `Mail.Send`; request `openid profile offline_access` as the sign-in and refresh-token scopes. Your organization may require an administrator to grant consent.
3. Put the application values in your local `.env`:
   ```dotenv
   MICROSOFT_CLIENT_ID=your-application-client-id
   MICROSOFT_CLIENT_SECRET=your-client-secret-value
   MICROSOFT_TENANT_ID=common
   MICROSOFT_REDIRECT_URI=http://localhost:3000/api/auth/microsoft/callback
   MICROSOFT_SCOPES=openid profile offline_access User.Read Mail.Send
   ```
4. Restart `npm run dev`, open a saved campaign and choose **Send email** → **Connect Outlook**. Sign in with the mailbox that should send the campaign. The connected mailbox is shown in the composer.
5. For AI prompt drafting, set `ANTHROPIC_API_KEY` in `.env` and restart the dev server.

3. **Phase 3 (next):** Microsoft Entra delegated OAuth and per-contact Microsoft Graph send, unsubscribe handling, local-day quota with transactional reservation, and Salesforce email Task logging.
4. **Phase 4:** Orum adapter, dial-list integration, and per-contact outcomes once API docs/credentials are supplied.
5. **Phase 5:** Optional Reply.io sequence integration behind a disabled feature flag.
6. **Production hardening:** Redis-backed rate limits, background send queue, observability, AWS deployment configuration, and security review.

## Known limitations in this initial foundation

- Salesforce contact retrieval is capped to 5,000 records per account result page; account pagination is supported by the API offset.
- Rate limiter is an in-memory development guard, not a multi-instance production limiter. Use Redis or another shared store for AWS.
- Refresh-token rotation, revocation, and expiry must be verified against Connected App policies before production use.
- Local file storage is intended for one local development instance. It serializes writes within the Node.js process; do not run multiple local app instances against the same JSON file.

## AWS deployment notes

A suitable AWS deployment is Next.js on ECS/Fargate or App Runner with an RDS PostgreSQL database. Put credentials in AWS Secrets Manager, enforce HTTPS, restrict database networking, configure a persistent encryption key, and use a shared rate-limit/queue service for multi-instance operation. Do not expose server environment variables with a `NEXT_PUBLIC_` prefix.

Audience discovery runs a Contact query whose Account relationship is filtered by the selected Account industry, region, team, and campaign type criteria. Salesforce's query response `totalSize` is used as the full matching Contact count. The UI loads the first 100 Contacts, then uses Salesforce query-locator continuation to load additional 100-contact pages without relying on SOQL `OFFSET` (which is limited for deep pagination).

Engagement counts are calculated for Contacts loaded into the current browser session; the metric notes distinguish the full matching count from activity totals among loaded Contacts. Searching in the table filters the Contacts currently loaded into the browser.

For this development version, query cursor state is kept in the running Node.js process and expires after 12 minutes. It is tied to the authenticated Salesforce user. This works for local development but must be moved to a shared cursor/session store (for example Redis) before a multi-instance or serverless AWS deployment.

## Tests

Run:

```bash
npm test
npm run typecheck
npm run lint
```

The current unit test covers Email, Call, and other Tasks, EmailMessage engagement, and empty input. Acceptance tests for the rollout:

| Test | Expected outcome |
|---|---|
| 50 emails/user/calendar day | The 51st send is refused server-side; counts are isolated per user and local calendar date. |
| 50 contacts/send | Selecting 51 contacts is rejected by the server even if the client is bypassed. |
| Engagement lookback | Only Task and EmailMessage records in the selected lookback window contribute. |
| Salesforce Campaign owner | Salesforce Campaign OwnerId equals the authenticated Salesforce User Id. |
| Salesforce permissions | A user cannot view records or fields unavailable to their Salesforce user. |
| OAuth state / PKCE | Invalid state or missing verifier fails; tokens are never exposed to browser code. |

## Roadmap

1. **Phase 1 (current):** Salesforce login, filters, account/contact discovery, engagement calculation.
2. **Phase 2:** Save app campaigns, campaign-member sync and Salesforce idempotency/retries.
3. **Phase 3:** Microsoft Entra delegated OAuth and per-contact Microsoft Graph send, unsubscribe handling, local-day quota with transactional reservation, and Salesforce email Task logging.
4. **Phase 4:** Orum adapter, dial-list integration, and per-contact outcomes once API docs/credentials are supplied.
5. **Phase 5:** Optional Reply.io sequence integration behind a disabled feature flag.
6. **Production hardening:** Redis-backed rate limits, background send queue, observability, AWS deployment configuration, and security review.

## Known limitations in this initial foundation

- Salesforce contact retrieval is capped to 5,000 records per account result page; account pagination is supported by the API offset.
- EmailMessage query currently uses `RelatedToId`; verify how your Salesforce org relates EmailMessage to Contact. Some orgs use activity relations or address fields.
- Rate limiter is an in-memory development guard, not a multi-instance production limiter. Use Redis or another shared store for AWS.
- Refresh-token rotation, revocation, and expiry must be verified against Connected App policies before production use.
- Run the typecheck and test suite in your development environment after installing dependencies and applying the migration.

## AWS deployment notes

A suitable AWS deployment is Next.js on ECS/Fargate or App Runner with an RDS PostgreSQL database. Put credentials in AWS Secrets Manager, enforce HTTPS, restrict database networking, configure a persistent encryption key, and use a shared rate-limit/queue service for multi-instance operation. Do not expose server environment variables with a `NEXT_PUBLIC_` prefix.

The discovery workspace has two selection stages:

1. **Matching Accounts:** `GET /api/accounts/overview` runs the validated Account filters against the signed-in Salesforce user's visible Accounts. It returns 10 Accounts per page and displays the overall matching Account count. A background analytics job processes all Contacts belonging to those 10 Accounts and fills in per-Account total, engaged, and not-engaged Contact counts. Load more advances the Account query locator by another 10 Accounts.
2. **Contacts in selected Accounts:** the user selects up to 50 Accounts and chooses Next. `GET /api/accounts?accountId=...` revalidates every Account ID using the same user's Salesforce access, then queries all Contacts attached to those Accounts. The existing full-audience engagement job calculates the selected-Account Contact totals while the contact table itself remains paginated at 100 rows.

Account overview, Contact-table, and background-metrics Salesforce query locators use separate cursor scopes and are bound to the authenticated app user. Per-Account metrics are calculated over all Contacts in each displayed Account, not only Contacts loaded into the browser table.

## Full-audience engagement KPIs

The dashboard starts a separate server-side analytics job after an audience search. It uses its own Salesforce Contact query locator, independent of the table's 100-record pagination. The job processes the complete matching Contact set in 500-Contact batches and runs grouped Task / EmailMessageRelation queries for each batch. The UI polls the authenticated job-status endpoint and displays progress; KPI cards remain in a calculating state until the entire audience is processed. Loading more table rows does not change the completed KPI totals.

Engagement definitions for the selected lookback window:

- **Email:** a Contact has a Task with `TaskSubtype = 'Email'`, or an EmailMessageRelation whose EmailMessage was created inside the lookback window.
- **Call:** a Contact has a Task with `TaskSubtype = 'Call'` created inside the lookback window.
- **Other tasks:** a Contact has a Task with another TaskSubtype (including a null subtype) created inside the lookback window.
- **Engaged:** the distinct union of Contacts in any of the three activity sets. A Contact with multiple activity types is counted once here.
- **Not engaged:** total matching Contacts minus the distinct engaged Contact count. Therefore engaged + not engaged always equals the matching Contact total.
- Email / Call / Other task category counts are non-exclusive and can overlap; they should not be added together to calculate engaged contacts.

The current background-job registry and cursor storage are in process memory for local development. This is intentionally suitable for the single-process local setup, not a multi-instance AWS deployment. Before production deployment, move job state/cursors to durable shared storage and dispatch the work through a queue/worker (for example SQS plus a persistent job store).

## Contact discovery and pagination

Audience discovery runs a Contact query whose Account relationship is filtered by the selected Account industry, region, team, and campaign type criteria. Salesforce's query response `totalSize` is used as the full matching Contact count. The UI loads the first 100 Contacts, then uses Salesforce query-locator continuation to load additional 100-contact pages without relying on SOQL `OFFSET` (which is limited for deep pagination).

Engagement counts are calculated for Contacts loaded into the current browser session; the metric notes distinguish the full matching count from activity totals among loaded Contacts. Searching in the table filters the Contacts currently loaded into the browser.

For this development version, query cursor state is kept in the running Node.js process and expires after 12 minutes. It is tied to the authenticated Salesforce user. This works for local development but must be moved to a shared cursor/session store (for example Redis) before a multi-instance or serverless AWS deployment.

## Tests

Run:

```bash
npm test
npm run typecheck
npm run lint
```

The current unit test covers Email, Call, and other Tasks, EmailMessage engagement, and empty input. Acceptance tests for the rollout:

| Test | Expected outcome |
|---|---|
| 50 emails/user/calendar day | The 51st send is refused server-side; counts are isolated per user and local calendar date. |
| 50 contacts/send | Selecting 51 contacts is rejected by the server even if the client is bypassed. |
| Engagement lookback | Only Task and EmailMessage records in the selected lookback window contribute. |
| Salesforce Campaign owner | Salesforce Campaign OwnerId equals the authenticated Salesforce User Id. |
| Salesforce permissions | A user cannot view records or fields unavailable to their Salesforce user. |
| OAuth state / PKCE | Invalid state or missing verifier fails; tokens are never exposed to browser code. |

## Roadmap

1. **Phase 1 (current):** Salesforce login, filters, account/contact discovery, engagement calculation.
2. **Phase 2:** Save app campaigns, campaign-member sync and Salesforce idempotency/retries.
3. **Phase 3:** Microsoft Entra delegated OAuth and per-contact Microsoft Graph send, unsubscribe handling, local-day quota with transactional reservation, and Salesforce email Task logging.
4. **Phase 4:** Orum adapter, dial-list integration, and per-contact outcomes once API docs/credentials are supplied.
5. **Phase 5:** Optional Reply.io sequence integration behind a disabled feature flag.
6. **Production hardening:** Redis-backed rate limits, background send queue, observability, AWS deployment configuration, and security review.

## Known limitations in this initial foundation

- Salesforce contact retrieval is capped to 5,000 records per account result page; account pagination is supported by the API offset.
- EmailMessage query currently uses `RelatedToId`; verify how your Salesforce org relates EmailMessage to Contact. Some orgs use activity relations or address fields.
- Rate limiter is an in-memory development guard, not a multi-instance production limiter. Use Redis or another shared store for AWS.
- Refresh-token rotation, revocation, and expiry must be verified against Connected App policies before production use.
- Run the typecheck and test suite in your development environment after installing dependencies and applying the migration.

## AWS deployment notes

A suitable AWS deployment is Next.js on ECS/Fargate or App Runner with an RDS PostgreSQL database. Put credentials in AWS Secrets Manager, enforce HTTPS, restrict database networking, configure a persistent encryption key, and use a shared rate-limit/queue service for multi-instance operation. Do not expose server environment variables with a `NEXT_PUBLIC_` prefix.

Audience discovery runs a Contact query whose Account relationship is filtered by the selected Account industry, region, team, and campaign type criteria. Salesforce's query response `totalSize` is used as the full matching Contact count. The UI loads the first 100 Contacts, then uses Salesforce query-locator continuation to load additional 100-contact pages without relying on SOQL `OFFSET` (which is limited for deep pagination).

Engagement counts are calculated for Contacts loaded into the current browser session; the metric notes distinguish the full matching count from activity totals among loaded Contacts. Searching in the table filters the Contacts currently loaded into the browser.

For this development version, query cursor state is kept in the running Node.js process and expires after 12 minutes. It is tied to the authenticated Salesforce user. This works for local development but must be moved to a shared cursor/session store (for example Redis) before a multi-instance or serverless AWS deployment.

## Tests

Run:

```bash
npm test
npm run typecheck
npm run lint
```

The current unit test covers Email, Call, and other Tasks, EmailMessage engagement, and empty input. Acceptance tests for the rollout:

| Test | Expected outcome |
|---|---|
| 50 emails/user/calendar day | The 51st send is refused server-side; counts are isolated per user and local calendar date. |
| 50 contacts/send | Selecting 51 contacts is rejected by the server even if the client is bypassed. |
| Engagement lookback | Only Task and EmailMessage records in the selected lookback window contribute. |
| Salesforce Campaign owner | Salesforce Campaign OwnerId equals the authenticated Salesforce User Id. |
| Salesforce permissions | A user cannot view records or fields unavailable to their Salesforce user. |
| OAuth state / PKCE | Invalid state or missing verifier fails; tokens are never exposed to browser code. |

## Roadmap

1. **Phase 1 (current):** Salesforce login, filters, account/contact discovery, engagement calculation.
2. **Phase 2:** Save app campaigns, campaign-member sync and Salesforce idempotency/retries.
3. **Phase 3:** Microsoft Entra delegated OAuth and per-contact Microsoft Graph send, unsubscribe handling, local-day quota with transactional reservation, and Salesforce email Task logging.
4. **Phase 4:** Orum adapter, dial-list integration, and per-contact outcomes once API docs/credentials are supplied.
5. **Phase 5:** Optional Reply.io sequence integration behind a disabled feature flag.
6. **Production hardening:** Redis-backed rate limits, background send queue, observability, AWS deployment configuration, and security review.

## Known limitations in this initial foundation

- Salesforce contact retrieval is capped to 5,000 records per account result page; account pagination is supported by the API offset.
- EmailMessage query currently uses `RelatedToId`; verify how your Salesforce org relates EmailMessage to Contact. Some orgs use activity relations or address fields.
- Rate limiter is an in-memory development guard, not a multi-instance production limiter. Use Redis or another shared store for AWS.
- Refresh-token rotation, revocation, and expiry must be verified against Connected App policies before production use.
- Run the typecheck and test suite in your development environment after installing dependencies and applying the migration.

## AWS deployment notes

A suitable AWS deployment is Next.js on ECS/Fargate or App Runner with an RDS PostgreSQL database. Put credentials in AWS Secrets Manager, enforce HTTPS, restrict database networking, configure a persistent encryption key, and use a shared rate-limit/queue service for multi-instance operation. Do not expose server environment variables with a `NEXT_PUBLIC_` prefix.
