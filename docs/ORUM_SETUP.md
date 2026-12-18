# Orum calling campaign setup

Campaign Manager uses Orum's documented CSV list import and outbound webhook capabilities. Orum remains the application that performs the calls.

## 1. Configure Campaign Manager

In your local `.env`:

```dotenv
ORUM_ENABLED=true
ORUM_WEBHOOK_SIGNING_KEY=replace-with-a-long-random-secret
ORUM_TASK_RECORDING_FIELD=
ORUM_TASK_CAMPAIGN_FIELD=
ORUM_TASK_OBJECTIONS_FIELD=
```

The signing key is a shared secret that you choose. Enter exactly the same value in Campaign Manager and in Orum's Webhook Signing Key field. Do not commit it to Git or share it in screenshots.

Optional Task field mappings:
- `ORUM_TASK_RECORDING_FIELD`: a createable Salesforce Task text/URL field for recording links.
- `ORUM_TASK_CAMPAIGN_FIELD`: a createable Salesforce Task field for the Salesforce Campaign ID.
- `ORUM_TASK_OBJECTIONS_FIELD`: a createable Salesforce Task text field for call objections.

Leave optional mappings empty to use standard Salesforce Task fields and the Task Description.

Restart the app after changing `.env`:

```powershell
npm run dev
```

## 2. Export an Orum call list

1. Open **Calling campaigns** in Campaign Manager.
2. Sync the saved Calling Campaign to Salesforce.
3. Open **Call queue**. Campaign Manager rechecks `MobilePhone`, `DoNotCall`, and recent activity before export.
4. Click **Export for Orum**.
5. In Orum, go to **Search Lists → Google CSV** and upload the downloaded file.
6. Keep all columns in the CSV, especially:
   - `SalesforceContactId`
   - `SalesforceAccountId`
   - `SalesforceCampaignId`
   - `CampaignManagerCampaignId`

The extra ID columns are returned in Orum's webhook payload, allowing the endpoint to identify the saved Campaign Manager campaign and Salesforce Contact precisely. The exported `Mobile` field comes from Salesforce `Contact.MobilePhone`; the standard `Phone` column is intentionally blank so this list uses mobile numbers only.

## 3. Configure Orum Webhooks

Orum Webhooks are an add-on feature. Confirm it is enabled for your Orum subscription.

In Orum:
1. Open **Settings → System → Webhooks**.
2. Choose the organization, if prompted.
3. Add a webhook for **Call Disposition Added** (`call-disposition-added`).
4. Set its URL to the endpoint displayed in the Campaign Manager call queue:
   `https://YOUR-PUBLIC-HOST/api/integrations/orum/webhook`
5. Paste the exact `ORUM_WEBHOOK_SIGNING_KEY` from Campaign Manager into **Webhook Signing Key**.
6. Save the webhook and use **Test Webhook**.
7. Check the Orum Webhook Logs if the test fails.

Campaign Manager checks the `x-webhook-signature` header, HMAC-SHA256 signature, and timestamp. Test payloads are acknowledged but never create Salesforce activity.

## 4. What happens after a call

For each `call-disposition-added` event, Campaign Manager:
- validates the signed webhook and checks the referenced campaign and Contact IDs;
- checks that the Orum-reported phone matches the Contact's saved Salesforce `MobilePhone`;
- records the disposition idempotently, so webhook retries do not create repeated call records;
- creates a completed Salesforce Task linked to the Contact (and Account when available);
- records the disposition, duration, notes, objections, recording URL and transcript when present;
- detects an existing nearby native `[Orum]` Task and reuses it instead of duplicating it;
- updates the call queue and removes completed Contacts from subsequent exports.

Salesforce permissions must allow the campaign owner to read the Contact and read/query and create Task records. The Task fields `Subject`, `WhoId`, and `Status` must be createable; the Task Status picklist must contain an active `Completed` value. Optional fields such as `CallDisposition`, `CallDurationInSeconds`, `Description`, and configured custom Task fields are written when create access is available. Task read access is used to detect and reuse a matching native `[Orum]` activity rather than creating a duplicate.

## 5. Local development and AWS hosting

Orum cannot call a `localhost` webhook. For a local test, expose the Next.js development server through a temporary public HTTPS tunnel and set `APP_URL` to that HTTPS address while the test tunnel is running. Do not use the tunnel as a production endpoint.

For AWS, deploy Campaign Manager behind a public HTTPS endpoint and set `APP_URL` to that host. Keep `ORUM_WEBHOOK_SIGNING_KEY` in the server's secret store/environment, not in source control. Preserve the application's `.local-data/campaigns.json` data directory on persistent storage; the webhook locates the saved campaign and its Salesforce owner from this local file.

## 6. Integration boundary

Orum's published documentation describes:
- prospect lists loaded from Salesforce reports or Google CSV uploads;
- outbound webhooks for completed call dispositions;
- custom CSV columns being included in the webhook payload.

The published webhook is outbound only: it sends events from Orum to Campaign Manager and does not upload prospects into Orum. The public Orum documentation does not describe a request API to create Orum lists or start calls programmatically. Reps therefore upload the exported CSV and initiate dialing from Orum's dialer. Campaign Manager automates eligibility, correlation, call-result ingestion and Salesforce Task logging around that supported workflow.

References:
- Orum [Search Lists](https://support.orum.com/en-US/orum/article/N--CDUJT-search-lists)
- Orum [Supported Salesforce Reports](https://support.orum.com/en-US/orum/article/ART-416-supported-salesforce-reports)
- Orum [Webhooks](https://support.orum.com/en-US/orum/article/ART-463-webhooks)
- Orum [Getting Started with Salesforce](https://support.orum.com/en-US/orum/article/ART-410-getting-started-with-salesforce)
