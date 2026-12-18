# Campaign Manager — Power Automate email sender

This replaces direct Microsoft Entra app registration and Microsoft Graph OAuth. For the local Campaign Manager instance, configure one Power Automate HTTP trigger URL and shared secret in the project's local `.env` file. The Outlook sender identity is read from the Office 365 connection already configured inside the flow.

> **Licensing check before you build:** Microsoft's current Power Automate guidance marks the **Request — When an HTTP request is received** trigger as **Premium**. The Office 365 Outlook **Send an email (V2)** connector is Standard, but the Request trigger may still require a Power Automate Premium license or trial for each applicable flow/user. Check your organization's license and DLP policy first. If the trigger is blocked or Premium isn't available, this HTTP-trigger design won't work on the base plan without an administrator-approved alternative.

The Office 365 Outlook connector uses the connection selected in the flow. Leave the Outlook action's **From (Send as)** field empty: the flow's connected mailbox is the sender. The .env setup is one shared flow for this local Campaign Manager instance, not dynamic per-Salesforce-user mailbox selection.

## 1. Create a flow for your mailbox

1. Sign in to [Power Automate](https://make.powerautomate.com/) using the Microsoft 365 account that should send these emails.
2. Create a new **Automated cloud flow**. Name it `Campaign Manager - Send Personalized Email`.
3. Choose the trigger **When an HTTP request is received**.
4. In the trigger settings, select **Anyone (legacy)** for who can trigger the flow. This is the legacy open-access mode; it does not require you to register an Entra application. The generated URL is protected by its signature and the additional shared-secret check below. If your organization has disabled the legacy Anyone mode, ask your Power Platform administrator what approved trigger is available. Do not switch to an Entra-authenticated trigger unless your organization can provide the required app/token setup.
5. Under **Request Body JSON Schema**, paste the contents of [power-automate-request-schema.json](./power-automate-request-schema.json).
6. Save the flow once so Power Automate generates the HTTP POST URL. Copy the complete URL, including its `sig=` query parameter. Treat the URL as a password.

## 2. Create a strong shared secret

Generate a random value of at least 24 characters (32 bytes or more is recommended). For example, in PowerShell:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Keep this value private. You will paste the same value into Campaign Manager and into the flow's Condition step.

## 3. Add the authorization check

Immediately after the HTTP trigger, add a **Condition**. Use this expression:

```text
equals(triggerOutputs()?['headers']?['x-campaign-manager-secret'], 'PASTE_THE_SAME_SHARED_SECRET_HERE')
```

- **If no**: add a **Response** action with Status Code `401` and Body:
  ```json
  {"success":false,"error":"Unauthorized"}
  ```
  Do not add a send-email action to this branch.
- **If yes**: continue with the steps below.

The flow URL signature and this separate header secret are both required. Turn on **Secure inputs** and **Secure outputs** in the HTTP trigger settings so message bodies and recipient details are not exposed in run history.

## 4. Read the connected Outlook sender

Inside the **If yes** branch, add **Office 365 Users → Get my profile (V2)**. Make sure the action uses the Outlook/Office 365 identity that should send the campaign (the same Microsoft 365 user who created this flow).

This profile action gives the flow a sender email and display name to return to Campaign Manager when it verifies the connection.

## 5. Branch for verify or send

Add a second **Condition** after Get my profile (V2), using:

```text
equals(triggerBody()?['action'], 'verify')
```

### If yes — connection verification

Add a **Response** action:
- Status Code: `200`
- Body (use the expression picker for the three dynamic values):

```json
{
  "success": true,
  "connected": true,
  "senderEmail": "@{coalesce(body('Get_my_profile_(V2)')?['mail'], body('Get_my_profile_(V2)')?['userPrincipalName'])}",
  "displayName": "@{body('Get_my_profile_(V2)')?['displayName']}"
}
```

### If no — send one personalized email

Add **Office 365 Outlook → Send an email (V2)**. Configure it as follows:

| Outlook field | Value |
|---|---|
| To | `triggerBody()?['to']` |
| Subject | `triggerBody()?['subject']` |
| Body | `triggerBody()?['html']` |
| CC | `join(triggerBody()?['cc'], ';')` |
| BCC | `join(triggerBody()?['bcc'], ';')` |
| Attachments | `triggerBody()?['attachments']` |
| From (Send as) | **Leave blank** |

The attachments objects already use the Office 365 Outlook connector property names `Name` and `ContentBytes`. For the Send an email (V2) action, the Body must remain HTML-enabled.

After the Outlook action succeeds, add a **Response** action:
- Status Code: `200`
- Body:

```json
{
  "success": true,
  "accepted": true,
  "senderEmail": "@{coalesce(body('Get_my_profile_(V2)')?['mail'], body('Get_my_profile_(V2)')?['userPrincipalName'])}",
  "displayName": "@{body('Get_my_profile_(V2)')?['displayName']}"
}
```

Turn on **Secure inputs** and **Secure outputs** for Get my profile (V2), Send an email (V2), and the Response action. If the designer exposes a retry policy for Send an email (V2), avoid automatic retries for send operations: a timeout can occur after Outlook has already accepted a message, and a retry could send a duplicate. Campaign Manager marks uncertain responses for manual review.

Save and turn on the flow.

## 6. Put the flow settings in your local .env

Open the `.env` file in the Campaign Manager project root (the same folder as `package.json`). Add the following values:

```dotenv
POWER_AUTOMATE_FLOW_URL="PASTE_THE_COMPLETE_TRIGGER_URL_HERE"
POWER_AUTOMATE_SHARED_SECRET="PASTE_THE_SAME_SECRET_USED_IN_THE_FLOW_CONDITION"
```

- `POWER_AUTOMATE_FLOW_URL` is the full signed HTTP POST URL copied from the Power Automate trigger, including the `sig=` parameter.
- `POWER_AUTOMATE_SHARED_SECRET` is the same long random value used in the trigger's authorization Condition.
- Do not commit `.env`, paste these values into GitHub, or share screenshots containing them. The actual project `.env` is ignored by Git; only the blank variable names belong in `.env.example`.

Restart the local app after saving `.env`:

```powershell
# Stop the running app with Ctrl+C, then:
npm run dev
```

When the email composer opens, Campaign Manager automatically calls the flow with `action: "verify"`. The flow's **Get my profile (V2)** action returns the connected Outlook email and display name; those are displayed in the From row. The **Refresh sender** button repeats this verification.

### What the Microsoft 365 sign-in does — and does not do

Sign in to Power Automate with the Microsoft 365 account whose mailbox should send the campaign. When you add **Office 365 Outlook → Send an email (V2)**, create/select that account's connector connection. The flow will send through that connection, and **Get my profile (V2)** reports the sender address automatically.

Campaign Manager does **not** open a separate Microsoft login window or discover a flow URL merely by detecting that you're signed in to the Power Automate website. You copy the flow's trigger URL and shared secret into `.env` once. The mailbox identity is then read from the flow itself.

For this local single-instance setup, all sends use the Outlook connection configured in that one flow. If several Salesforce users sign in to the same local app, they will all send through that flow's mailbox. Per-Salesforce-user sender routing is not implemented in this .env mode.

## Capabilities and limits in this local connector version

- Campaign Manager sends one HTTP request / one Power Automate run per Contact, with one separate Outlook email per Contact. The maximum campaign batch is still 50.
- Immediately before sending, Campaign Manager rechecks Salesforce email opt-out and recent engagement.
- CC, BCC, HTML subject/body, merge fields, and normal file attachments are passed to the flow.
- Photos are included as **file attachments**. The standard Send an email (V2) action mapping in this flow does not implement Content-ID inline images; do not use CID image placeholders with this connector.
- Maximum 8 files and 2.8 MB combined per message in this local implementation.
- The flow's successful Response means the Outlook connector action completed. It does not prove inbox delivery. Check the sender's Sent Items for the message.
- The trigger URL and shared secret in `.env` are sensitive. Do not paste them into chat, source code, screenshots, GitHub, or logs.
- The HTTP trigger's **Anyone (legacy)** setting is open to anyone who obtains the signed URL. Keep the URL private, keep the shared secret long/random, and enable secure inputs/outputs. This setup is for your local development workflow, not a production public service.
