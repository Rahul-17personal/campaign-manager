# Salesforce-driven Campaign Manager access control

## Access levels

Campaign Manager derives data visibility from the Salesforce identity used for the current login. The application does not trust a role, team, owner ID, or administrator flag sent by the browser. It resolves the current authenticated Salesforce User and checks their Salesforce Profile name and/or active Campaign Manager administrator Permission Set assignment.

| Effective level | How it is determined | Campaign visibility |
|---|---|---|
| System administrator | Salesforce Profile named `System Administrator`, `Super Admin` or `Super Administrator`, or an active assignment of the exact `Campaign_Manager_Admin` Permission Set | All Campaign Manager campaigns in the same Salesforce org |
| Manager | Current user's `UserRole` plus all descendant roles in the Salesforce `UserRole.ParentRoleId` tree | Campaigns owned by the signed-in user and users in descendant roles |
| Standard user | Default, or when hierarchy cannot be verified | Campaigns owned by the signed-in user only |

Users in the same Salesforce role are not automatically treated as each other's subordinates. The resolver adds the signed-in user separately and adds users assigned to descendant roles only.

## Salesforce setup

Create and assign the following Permission Sets in Salesforce Setup → Permission Sets.

### 1. Campaign_Manager_Admin

The Permission Set **API Name must be exactly** `Campaign_Manager_Admin`. Assign it to approved Campaign Manager administrators who do not already use a trusted Salesforce administrator profile. Salesforce profiles named `System Administrator`, `Super Admin`, or `Super Administrator` are also recognised as Campaign Manager administrators.

Required system permissions:

- **View Setup and Configuration** — Salesforce restricts reads from `PermissionSetAssignment` to users with View Setup and Configuration, Assign Permission Sets, or Manage Users. Campaign Manager checks the active assignment of this exact Permission Set; query failure never grants administrator access.
- **View Roles and Role Hierarchy** — required when reading the `UserRole` hierarchy.
- **View All Users** — required for the complete organisation-wide team list and campaign-owner role labels.
- **Campaign object: Read + View All Records** — required for organisation-wide Salesforce Campaign reporting. View All Records on Campaign overrides Campaign record sharing only; it does not grant access to unrelated objects.
- Ensure the Salesforce user is enabled as a **Marketing User** where your Salesforce org requires it for Campaign object access.

Do not grant Modify All Data or View All Data merely for Campaign Manager. The application uses its own campaign-owner scope and the signed-in user's Salesforce OAuth session.

### 2. Campaign_Manager_Hierarchy_Access

Create a Permission Set with the exact API Name `Campaign_Manager_Hierarchy_Access` and assign it to managers who should see their Salesforce role hierarchy in Campaign Manager.

Required permissions:

- **View Roles and Role Hierarchy**
- **Campaign object: Read** (do not grant View All Records for managers)
- User visibility for the signed-in manager and users in subordinate roles.

The signed-in manager's Salesforce user must also be able to query the User records belonging to the subordinate roles returned by their hierarchy. If Salesforce does not return those records, Campaign Manager fails closed to the current user's own campaigns and displays a warning in Reports.

Standard users do not need either Permission Set for personal campaign access. They remain scoped to their own campaigns.

## Accounts as Campaign Members

Campaign Manager derives a unique parent Account list from each campaign's selected Contacts by reading their Salesforce `Contact.AccountId`. During Salesforce sync, after Contact Campaign Members are verified, the app checks whether the connected org exposes the `CampaignMember.AccountId` field.

If the Salesforce org has **Accounts as Campaign Members** enabled and the authenticated user can create CampaignMember Account records, Campaign Manager creates one Account Campaign Member for each distinct parent Account. Existing Account Campaign Members are checked first, so retries do not create duplicates.

Enable **Accounts as Campaign Members** in Salesforce Setup → Campaign Settings. Salesforce documents that the CampaignMember `AccountId` field is available only when this org setting is enabled. See the [Salesforce guide to adding Accounts as Campaign Members](https://help.salesforce.com/s/articleView?id=sf.campaigns_account_campaign_member_add.htm&language=en_US&type=5) and the [CampaignMember object reference](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-campaignmember.html).

If the feature is disabled, Campaign Manager still shows the parent Accounts derived from the Contacts, but Salesforce sync reports that Account Campaign Members were not added. After enabling the feature and granting CampaignMember create access, use **Retry Account Sync** on the saved campaign. Contact Members are not duplicated during this retry.

The Salesforce Campaign Details page will then show both Contact and Account records in its Campaign Members related list. Opportunity creation can use each associated Salesforce Account ID as `Opportunity.AccountId`; this feature associates the Accounts but does not create Opportunities automatically.

The connected Salesforce user also needs permission to create CampaignMember records (and field-level Create access to `CampaignMember.AccountId`). The Campaign Manager sync checks the object/field describe response before attempting Account member creation.

### Automatically cover Contacts added directly in Salesforce

The Campaign Manager sync handles Contacts selected in this application. To apply the same rule when a user adds a Contact to a Campaign directly in Salesforce, create a Salesforce **record-triggered Flow** on Campaign Member:

1. In Setup → Flows, create a **Record-Triggered Flow** on **Campaign Member**.
2. Trigger when a record is **created**. Set an entry condition: `ContactId Is Null = False`. Use an after-save flow (Actions and Related Records).
3. Add **Get Records** on Contact where `Id = $Record.ContactId`; store the Contact's `AccountId`.
4. Add a Decision: continue only when the Contact's `AccountId` is not null.
5. Add **Get Records** on Campaign Member where both `CampaignId = $Record.CampaignId` and `AccountId = Contact.AccountId`.
6. If no matching Account Campaign Member exists, add **Create Records** for Campaign Member and set:
   - `CampaignId = $Record.CampaignId`
   - `AccountId = Contact.AccountId`
7. Save and activate the Flow.

The duplicate check prevents multiple Account Campaign Members when multiple Contacts from the same Account are added to one Campaign. The Flow's entry condition excludes Account Campaign Members (their ContactId is null), preventing the Flow from triggering recursively on the Account record it creates. Test with one Contact, then a second Contact from the same Account, and confirm the Campaign has one Contact Member per Contact and one Account Member for that Account.

Salesforce documents record-triggered automation that creates Campaign Members and supports Campaign Member as a Flow object. See [Salesforce's automatic Campaign Member Flow example](https://help.salesforce.com/s/articleView?id=000388103&language=en_US&type=1) and [CampaignMember object reference](https://developer.salesforce.com/docs/platform/object-reference/references/standard-objects/object-campaignmember.html).


## Campaign lifecycle and deletion

### Status changes

Users may change Campaign Status on Campaign records they can access, provided their Salesforce user has:

- Campaign object **Read + Edit**.
- **Marketing User** enabled on their Salesforce User record.
- Field-level Edit access to Campaign `Status` and `EndDate`.

Campaign Manager offers the requested active picklist values `Planned`, `Pending`, and `Completed`. Salesforce Campaign Status is a configurable picklist; add these exact values and activate them under Setup → Object Manager → Campaign → Fields & Relationships → Status. If a value is not active in the org, Campaign Manager will not offer it.

When a user selects **Completed**, Campaign Manager sets Salesforce Campaign `EndDate` to the user's local calendar date at the time of selection. Changing the status back to Planned or Pending clears EndDate when Salesforce allows the field to be cleared.

For an unsynced Campaign Manager draft, the selected status and end date are saved with the local campaign and included when the Salesforce Campaign is first created.

### Delete access

Only users recognised as Campaign Manager administrators see the delete action: Salesforce profiles named `System Administrator`, `Super Admin`, or `Super Administrator`, or users with the active `Campaign_Manager_Admin` Permission Set.

For deletion of synced and Salesforce-native campaigns, the administrator's Salesforce user also needs:

- Campaign object **Delete** permission.
- **Marketing User** enabled on their Salesforce User record.

A synced Campaign Manager campaign is deleted from Salesforce first. The local Campaign Manager record is removed only after Salesforce confirms deletion. An unsynced local draft is removed from Campaign Manager only. A Salesforce-native campaign is deleted directly from Salesforce.

Salesforce deletion moves the Campaign to the Recycle Bin; Salesforce may also remove associated campaign events, tasks, and attachments. Confirm the impact before deleting. Contacts and Leads themselves are not deleted with the Campaign.



## Runtime behaviour

- The server checks `PermissionSetAssignment` for the current user's non-revoked, non-expired `Campaign_Manager_Admin` assignment.
- If the user is not an app administrator, the server reads their Salesforce `UserRoleId`, loads the role tree, and resolves users in descendant roles.
- The access decision is cached in-process for 30 seconds. A new login or a later request refreshes the scope after the cache expires.
- If Salesforce denies access to setup objects, role records, or subordinate User records, access is reduced to the signed-in user's own campaigns. It is never widened on a lookup error.
- Campaign reads and writes are scoped by both Salesforce Org ID and the verified owner scope in the server-side storage layer.
- Reports query active Salesforce Users within the verified scope to populate team and owner pickers, even when a role has no Campaign Manager-created campaign. Team names come from the campaign owner's Salesforce `UserRole.Name`.
- Reports query Salesforce `Campaign` records directly. Salesforce-native campaigns are included alongside local Campaign Manager batches; records are de-duplicated by linked Salesforce Campaign ID.
- Team and owner report filters are generated from the already-authorized campaign set. Changing a filter cannot reveal another team's data.

## Deployment and storage limitation

The current campaign repository persists campaigns in `.local-data/campaigns.json`. Multiple signed-in users can share campaign data and hierarchy filtering on a **single application instance with one shared data directory**. This is not a safe shared datastore for horizontally scaled EC2 instances or multiple Next.js processes. Before running multiple app instances, move campaign, contact, cadence, and audit data to the shared PostgreSQL database and use transactional owner-scoped queries. The existing Prisma schema is a starting point but does not yet represent every field in the active JSON campaign model.

In production, keep `LOCAL_AUTH_MODE=database` so Salesforce users and encrypted OAuth tokens are persisted in PostgreSQL. Do not use `LOCAL_AUTH_MODE=memory` outside local development.

## Validation checklist

1. Assign `Campaign_Manager_Admin` to one test administrator. Grant Campaign Read + View All Records and User View All Users, then confirm Reports shows all accessible org campaigns and active teams.
2. Assign `Campaign_Manager_Hierarchy_Access` to a manager with Campaign Read (without View All Records) and at least one subordinate Salesforce role.
3. Create campaigns as a manager, a subordinate, a same-role peer, and an unrelated user.
4. Confirm the manager sees their own and subordinate campaigns, but not same-role peers or unrelated users.
5. Confirm a standard user sees only their own campaigns.
6. Remove the admin Permission Set and confirm organisation-wide visibility expires after the short access-cache window.
7. Test with users whose Salesforce profile cannot query PermissionSetAssignment or UserRole and confirm the application falls back to personal scope rather than broadening access.
