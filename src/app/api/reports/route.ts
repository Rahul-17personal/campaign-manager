import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { listLocalCampaigns, type LocalCampaign } from "@/lib/campaigns/storage";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn, soqlLiteral } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";
import {
  associateCampaignOpportunities,
  summarizeCampaignOpportunities,
  type OpportunityAssociationInput,
} from "@/lib/campaigns/opportunities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedRanges = ["7d", "30d", "90d", "all"] as const;
type ReportRange = (typeof allowedRanges)[number];
type CampaignChannel = "EMAIL" | "CALL" | "OTHER";
type SourceType = "CAMPAIGN_MANAGER" | "SALESFORCE";

type SalesforceOwner = {
  id: string;
  name: string;
  username: string | null;
  roleId: string | null;
  roleName: string;
};

type SalesforceCampaignSnapshot = {
  id: string;
  name: string;
  type: string | null;
  status: string | null;
  ownerId: string;
  ownerName: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  isActive: boolean | null;
  startDate: string | null;
  endDate: string | null;
  numberOfContacts: number;
  numberOfLeads: number;
  numberOfResponses: number;
  numberSent: number;
};

const MAX_SALESFORCE_ROWS = 50_000;
const SALESFORCE_QUERY_BATCH = 200;

function count<T>(items: T[], predicate: (item: T) => boolean) {
  return items.filter(predicate).length;
}

function textField(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberField(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function relationship(record: SfRecord, name: string): SfRecord | null {
  const value = record[name];
  return value && typeof value === "object" ? value as SfRecord : null;
}

function channelFromSalesforceType(value: string | null): CampaignChannel {
  const type = (value ?? "").toLowerCase();
  if (/email|e-mail|newsletter/.test(type)) return "EMAIL";
  if (/call|phone|dial/.test(type)) return "CALL";
  return "OTHER";
}

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

async function loadVisibleSalesforceUsers(
  client: SalesforceClient,
  access: NonNullable<Awaited<ReturnType<typeof apiCampaignUser>>["access"]>,
): Promise<Map<string, SalesforceOwner>> {
  const records: SfRecord[] = [];
  const fields = "Id, Name, Username, UserRoleId, UserRole.Name";
  if (access.visibility.allOrg) {
    records.push(...await client.queryAllPages<SfRecord>(
      "SELECT " + fields + " FROM User WHERE IsActive = true ORDER BY Name",
      MAX_SALESFORCE_ROWS,
    ));
  } else {
    const ownerIds = access.visibility.ownerSalesforceUserIds;
    for (let offset = 0; offset < ownerIds.length; offset += SALESFORCE_QUERY_BATCH) {
      const batch = ownerIds.slice(offset, offset + SALESFORCE_QUERY_BATCH);
      records.push(...await client.queryAllPages<SfRecord>(
        "SELECT " + fields + " FROM User WHERE Id IN " + soqlIn(batch) + " ORDER BY Name",
        Math.max(batch.length, 1),
      ));
    }
  }

  const owners = new Map<string, SalesforceOwner>();
  for (const record of records) {
    const id = textField(record.Id);
    if (!id) continue;
    const role = relationship(record, "UserRole");
    owners.set(id, {
      id,
      name: textField(record.Name) ?? textField(record.Username) ?? "Salesforce user",
      username: textField(record.Username),
      roleId: textField(record.UserRoleId),
      roleName: (role ? textField(role.Name) : null) ?? "No Salesforce Role",
    });
  }
  return owners;
}

async function loadSalesforceCampaigns(
  client: SalesforceClient,
  ownerIds: string[],
  allOrg: boolean,
  cutoff: Date | null,
): Promise<SalesforceCampaignSnapshot[]> {
  const description = await client.describeObject("Campaign");
  const availableFields = new Set(description.fields.map((field) => field.name));
  const requiredFields = ["Id", "Name", "OwnerId", "CreatedDate"];
  const missingRequired = requiredFields.filter((field) => !availableFields.has(field));
  if (missingRequired.length) {
    throw new Error("Salesforce Campaign is missing readable required fields: " + missingRequired.join(", ") + ".");
  }

  const optionalFields = [
    "Type", "Status", "StartDate", "EndDate", "IsActive",
    "NumberOfContacts", "NumberOfLeads", "NumberOfResponses", "NumberSent",
    "CreatedById", "LastModifiedDate",
  ];
  const selectedFields = [...requiredFields, ...optionalFields.filter((field) => availableFields.has(field))];
  if (availableFields.has("CreatedById")) selectedFields.push("CreatedBy.Name");
  selectedFields.push("Owner.Name");

  const dateClause = cutoff ? " AND CreatedDate >= " + cutoff.toISOString() : "";
  const baseQuery = "SELECT " + selectedFields.join(", ") + " FROM Campaign";
  const queryRows = async (ownerBatch?: string[]) => {
    const where = ownerBatch?.length ? " WHERE OwnerId IN " + soqlIn(ownerBatch) + dateClause
      : dateClause ? " WHERE CreatedDate >= " + cutoff?.toISOString() : "";
    return client.queryAllPages<SfRecord>(
      baseQuery + where + " ORDER BY CreatedDate DESC",
      MAX_SALESFORCE_ROWS,
    );
  };

  let records: SfRecord[] = [];
  if (allOrg) {
    records = await queryRows();
  } else {
    const permittedOwnerIds = ownerIds.length ? ownerIds : [];
    for (let offset = 0; offset < permittedOwnerIds.length; offset += SALESFORCE_QUERY_BATCH) {
      const batch = permittedOwnerIds.slice(offset, offset + SALESFORCE_QUERY_BATCH);
      records.push(...await queryRows(batch));
      if (records.length >= MAX_SALESFORCE_ROWS) break;
    }
  }

  const unique = new Map<string, SfRecord>();
  for (const record of records) {
    const id = textField(record.Id);
    if (id) unique.set(id, record);
  }

  return [...unique.values()].map((record) => {
    const owner = relationship(record, "Owner");
    const createdBy = relationship(record, "CreatedBy");
    return {
      id: String(record.Id),
      name: textField(record.Name) ?? "Untitled Salesforce campaign",
      type: textField(record.Type),
      status: textField(record.Status),
      ownerId: textField(record.OwnerId) ?? "",
      ownerName: owner ? textField(owner.Name) : null,
      createdByName: createdBy ? textField(createdBy.Name) : null,
      createdAt: textField(record.CreatedDate) ?? new Date(0).toISOString(),
      updatedAt: textField(record.LastModifiedDate) ?? textField(record.CreatedDate) ?? new Date(0).toISOString(),
      isActive: typeof record.IsActive === "boolean" ? record.IsActive : null,
      startDate: isoOrNull(record.StartDate),
      endDate: isoOrNull(record.EndDate),
      numberOfContacts: numberField(record.NumberOfContacts),
      numberOfLeads: numberField(record.NumberOfLeads),
      numberOfResponses: numberField(record.NumberOfResponses),
      numberSent: numberField(record.NumberSent),
    };
  });
}

async function loadSalesforceCampaignAccountCounts(
  client: SalesforceClient,
  campaignIds: string[],
): Promise<{ accountIds: Map<string, Set<string>>; truncated: boolean }> {
  const accountIdsByCampaign = new Map<string, Set<string>>();
  let truncated = false;
  if (!campaignIds.length) return { accountIds: new Map(), truncated: false };

  const memberDescribe = await client.describeObject("CampaignMember");
  const supportsAccountCampaignMembers = memberDescribe.fields.some((field) => field.name === "AccountId");
  const accountFieldSelect = supportsAccountCampaignMembers ? ", AccountId" : "";
  const accountMemberFilter = supportsAccountCampaignMembers
    ? " AND (AccountId != null OR Contact.AccountId != null)"
    : " AND ContactId != null AND Contact.AccountId != null";

  for (let offset = 0; offset < campaignIds.length; offset += 100) {
    const batch = campaignIds.slice(offset, offset + 100);
    const members = await client.queryAllPages<SfRecord>(
      "SELECT CampaignId" + accountFieldSelect + ", Contact.AccountId FROM CampaignMember"
        + " WHERE CampaignId IN " + soqlIn(batch) + accountMemberFilter,
      MAX_SALESFORCE_ROWS,
    );
    if (members.length >= MAX_SALESFORCE_ROWS) truncated = true;

    for (const member of members) {
      const campaignId = textField(member.CampaignId);
      const directAccountId = supportsAccountCampaignMembers ? textField(member.AccountId) : null;
      const contact = relationship(member, "Contact");
      const accountId = directAccountId ?? (contact ? textField(contact.AccountId) : null);
      if (!campaignId || !accountId) continue;
      const accountIds = accountIdsByCampaign.get(campaignId) ?? new Set<string>();
      accountIds.add(accountId);
      accountIdsByCampaign.set(campaignId, accountIds);
    }
  }

  return { accountIds: accountIdsByCampaign, truncated };
}

async function loadSalesforceOpportunities(
  client: SalesforceClient,
  accountIds: string[],
  campaignIds: string[],
  instanceUrl: string,
): Promise<{ opportunities: OpportunityAssociationInput[]; truncated: boolean }> {
  const uniqueAccountIds = [...new Set(accountIds)];
  const uniqueCampaignIds = [...new Set(campaignIds)];
  if (!uniqueAccountIds.length && !uniqueCampaignIds.length) {
    return { opportunities: [], truncated: false };
  }

  const description = await client.describeObject("Opportunity");
  const available = new Set(description.fields.map((field) => field.name));
  const required = ["Id", "Name", "StageName", "IsClosed", "IsWon"];
  const missing = required.filter((field) => !available.has(field));
  if (missing.length) {
    throw new Error("Salesforce Opportunity is missing readable fields: " + missing.join(", ") + ".");
  }

  const supportsAccountId = available.has("AccountId");
  const supportsCampaignId = available.has("CampaignId");
  if ((!supportsAccountId || !uniqueAccountIds.length) && (!supportsCampaignId || !uniqueCampaignIds.length)) {
    throw new Error("No readable AccountId or CampaignId relationship is available on Salesforce Opportunity.");
  }

  const selected = [
    ...required,
    ...(supportsAccountId ? ["AccountId"] : []),
    ...(supportsCampaignId ? ["CampaignId"] : []),
    ...(available.has("CloseDate") ? ["CloseDate"] : []),
  ];
  const recordsById = new Map<string, SfRecord>();
  let truncated = false;
  const loadByRelationship = async (field: "AccountId" | "CampaignId", ids: string[]) => {
    for (let offset = 0; offset < ids.length; offset += 100) {
      const remaining = MAX_SALESFORCE_ROWS - recordsById.size;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const batch = ids.slice(offset, offset + 100);
      const rows = await client.queryAllPages<SfRecord>(
        "SELECT " + selected.join(", ") + " FROM Opportunity WHERE " + field
          + " IN " + soqlIn(batch)
          + (available.has("CloseDate") ? " ORDER BY CloseDate DESC NULLS LAST" : ""),
        remaining,
      );
      for (const row of rows) {
        const id = textField(row.Id);
        if (id) recordsById.set(id, row);
      }
      if (rows.length >= remaining) {
        truncated = true;
        break;
      }
    }
  };

  if (supportsAccountId && uniqueAccountIds.length) await loadByRelationship("AccountId", uniqueAccountIds);
  if (supportsCampaignId && uniqueCampaignIds.length && !truncated) {
    await loadByRelationship("CampaignId", uniqueCampaignIds);
  }

  const baseUrl = instanceUrl.replace(/\/+$/, "");
  return {
    opportunities: [...recordsById.values()].map((record) => {
      const id = textField(record.Id) ?? "";
      return {
        id,
        name: textField(record.Name) ?? "Unnamed Opportunity",
        accountId: textField(record.AccountId),
        campaignId: textField(record.CampaignId),
        stageName: textField(record.StageName) ?? "Stage not set",
        isClosed: record.IsClosed === true,
        isWon: record.IsWon === true,
        closeDate: textField(record.CloseDate),
        salesforceUrl: baseUrl + "/lightning/r/Opportunity/" + id + "/view",
      };
    }),
    truncated,
  };
}

function salesforceMetrics(snapshot: SalesforceCampaignSnapshot | undefined, localFields?: Record<string, unknown>) {
  return {
    members: snapshot ? snapshot.numberOfContacts + snapshot.numberOfLeads : 0,
    contacts: snapshot?.numberOfContacts ?? 0,
    leads: snapshot?.numberOfLeads ?? 0,
    responses: snapshot?.numberOfResponses ?? 0,
    numberSent: snapshot?.numberSent ?? 0,
    status: snapshot?.status ?? textField(localFields?.Status),
    type: snapshot?.type ?? null,
    isActive: snapshot?.isActive ?? null,
    startDate: snapshot?.startDate ?? null,
    endDate: snapshot?.endDate ?? textField(localFields?.EndDate),
  };
}

function emptyEmailStats() {
  return { accepted: 0, failed: 0, skipped: 0, uncertain: 0, sending: 0, notSent: 0 };
}
function emptyCallingStats() {
  return { completed: 0, failed: 0, skipped: 0, queued: 0, inProgress: 0, notStarted: 0 };
}

export async function GET(request: NextRequest) {
  const auth = await apiCampaignUser(request, "manager-reports");
  if (auth.response || !auth.user || !auth.access) {
    return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const requestedRange = request.nextUrl.searchParams.get("range") ?? "30d";
  if (!allowedRanges.includes(requestedRange as ReportRange)) {
    return NextResponse.json({ error: "Range must be 7d, 30d, 90d or all." }, { status: 400 });
  }
  const range = requestedRange as ReportRange;
  const requestedTeam = request.nextUrl.searchParams.get("team")?.trim() ?? "";
  const requestedOwner = request.nextUrl.searchParams.get("owner")?.trim() ?? "";
  const generatedAt = new Date();
  const cutoff = range === "all"
    ? null
    : new Date(generatedAt.getTime() - Number(range.slice(0, -1)) * 24 * 60 * 60 * 1000);

  try {
    const stored = await listLocalCampaigns(auth.user.salesforceOrgId, auth.access.visibility);
    const salesforce = await SalesforceClient.forUser(auth.user.id);

    let campaignActions = {
      canUpdateStatus: false,
      canCreateStatus: false,
      canSetEndDate: false,
      canCreateEndDate: false,
      statusOptions: [] as string[],
      canDeleteFromSalesforce: false,
      warning: null as string | null,
    };
    try {
      const description = await salesforce.describeObject("Campaign");
      const fields = new Map(description.fields.map((field) => [field.name, field]));
      const statusField = fields.get("Status");
      const endDateField = fields.get("EndDate");
      const requestedValues = ["Planned", "Pending", "Completed"];
      const activeValues = (statusField?.picklistValues ?? [])
        .filter((option) => option.active)
        .map((option) => option.value);
      campaignActions = {
        canUpdateStatus: Boolean(description.updateable && statusField?.updateable),
        canCreateStatus: Boolean(description.createable && statusField?.createable),
        canSetEndDate: Boolean(description.updateable && endDateField?.updateable),
        canCreateEndDate: Boolean(description.createable && endDateField?.createable),
        statusOptions: requestedValues.flatMap((requested) => {
          const actual = activeValues.find((value) => value.toLowerCase() === requested.toLowerCase());
          return actual ? [actual] : [];
        }),
        canDeleteFromSalesforce: Boolean(description.deletable),
        warning: requestedValues.some((requested) => !activeValues.some((value) => value.toLowerCase() === requested.toLowerCase()))
          ? "One or more requested statuses are not active Salesforce Campaign Status picklist values. Configure Planned, Pending and Completed in Salesforce Setup to enable all transitions."
          : null,
      };
    } catch (error) {
      campaignActions.warning = error instanceof Error
        ? error.message
        : "Salesforce Campaign edit/delete permissions could not be inspected.";
      log("warn", "Salesforce Campaign action permissions could not be resolved", {
        error: campaignActions.warning,
      });
    }

    let users = new Map<string, SalesforceOwner>();
    let userMetadataWarning: string | null = null;
    try {
      users = await loadVisibleSalesforceUsers(salesforce, auth.access);
    } catch (error) {
      userMetadataWarning = error instanceof Error ? error.message : "Salesforce user and role metadata could not be loaded.";
      log("warn", "Salesforce report team list could not be resolved", { error: userMetadataWarning });
    }

    // Keep the signed-in user present even if Salesforce user listing is restricted.
    if (!users.has(auth.user.salesforceUserId)) {
      users.set(auth.user.salesforceUserId, {
        id: auth.user.salesforceUserId,
        name: auth.user.salesforceUsername ?? "Current Salesforce user",
        username: auth.user.salesforceUsername,
        roleId: auth.access.roleId,
        roleName: auth.access.roleName ?? "No Salesforce Role",
      });
    }

    let salesforceCampaigns: SalesforceCampaignSnapshot[] = [];
    let salesforceCampaignWarning: string | null = null;
    try {
      salesforceCampaigns = await loadSalesforceCampaigns(
        salesforce,
        auth.access.visibility.ownerSalesforceUserIds,
        Boolean(auth.access.visibility.allOrg),
        cutoff,
      );
    } catch (error) {
      salesforceCampaignWarning = error instanceof Error
        ? error.message
        : "Salesforce Campaign records could not be loaded.";
      log("warn", "Salesforce Campaign report records could not be loaded", {
        salesforceUserId: auth.user.salesforceUserId,
        error: salesforceCampaignWarning,
      });
    }

    // Include a locally saved campaign when its linked Salesforce Campaign was
    // created inside the selected range, even if the local draft itself is older.
    const salesforceCampaignIdsInRange = new Set(salesforceCampaigns.map((campaign) => campaign.id));
    const selectedLocal = stored.filter((campaign) =>
      (!cutoff || Date.parse(campaign.createdAt) >= cutoff.getTime())
      || Boolean(campaign.salesforceCampaignId && salesforceCampaignIdsInRange.has(campaign.salesforceCampaignId)),
    );

    const ownerIdsToResolve = [...new Set([
      ...selectedLocal.map((campaign) => campaign.ownerSalesforceUserId),
      ...salesforceCampaigns.map((campaign) => campaign.ownerId),
    ].filter(Boolean))].filter((id) => !users.has(id));
    if (ownerIdsToResolve.length) {
      try {
        for (let offset = 0; offset < ownerIdsToResolve.length; offset += SALESFORCE_QUERY_BATCH) {
          const batch = ownerIdsToResolve.slice(offset, offset + SALESFORCE_QUERY_BATCH);
          const records = await salesforce.queryAllPages<SfRecord>(
            "SELECT Id, Name, Username, UserRoleId, UserRole.Name FROM User WHERE Id IN " + soqlIn(batch),
            batch.length,
          );
          for (const record of records) {
            const id = textField(record.Id);
            if (!id) continue;
            const role = relationship(record, "UserRole");
            users.set(id, {
              id,
              name: textField(record.Name) ?? textField(record.Username) ?? "Salesforce user",
              username: textField(record.Username),
              roleId: textField(record.UserRoleId),
              roleName: (role ? textField(role.Name) : null) ?? "No Salesforce Role",
            });
          }
        }
      } catch (error) {
        log("warn", "Some Salesforce campaign owner names could not be resolved", {
          error: error instanceof Error ? error.message : "Salesforce User owner lookup failed.",
        });
      }
    }

    const teamsSet = new Set<string>();
    for (const owner of users.values()) teamsSet.add(owner.roleName);
    for (const campaign of selectedLocal) {
      const roleName = users.get(campaign.ownerSalesforceUserId)?.roleName;
      teamsSet.add(roleName ?? campaign.team ?? "Unassigned");
    }
    for (const campaign of salesforceCampaigns) {
      teamsSet.add(users.get(campaign.ownerId)?.roleName ?? "Unassigned");
    }
    const teams = [...teamsSet].filter(Boolean).sort((a, b) => a.localeCompare(b));

    const localSalesforceIds = new Set(stored.map((campaign) => campaign.salesforceCampaignId).filter(Boolean));
    let salesforceCampaignAccountIds = new Map<string, Set<string>>();
    let accountRollupWarning: string | null = null;
    try {
      // Query every visible Salesforce Campaign, including Campaign Manager
      // campaigns already linked to Salesforce, so direct Account Members count.
      const accountRollup = await loadSalesforceCampaignAccountCounts(
        salesforce,
        salesforceCampaigns.map((campaign) => campaign.id),
      );
      salesforceCampaignAccountIds = accountRollup.accountIds;
      if (accountRollup.truncated) {
        accountRollupWarning = "At least one Campaign Member query reached the 50,000-record cap; some campaign Account totals may be partial.";
      }
    } catch (error) {
      accountRollupWarning = error instanceof Error
        ? error.message
        : "Salesforce Campaign Member Account relationships could not be loaded.";
      log("warn", "Salesforce Campaign Account rollup could not be loaded", {
        error: accountRollupWarning,
      });
    }

    const localRows = selectedLocal.map((campaign: LocalCampaign) => {
      const creator = users.get(campaign.ownerSalesforceUserId);
      const snapshot = salesforceCampaigns.find((item) => item.id === campaign.salesforceCampaignId);
      const isEmail = (campaign.channel ?? "EMAIL") === "EMAIL";
      const contacts = campaign.contacts;
      const cadence = campaign.emailCadence ?? null;
      const metrics = salesforceMetrics(snapshot, campaign.salesforceFields);
      const team = creator?.roleName ?? campaign.team ?? "Unassigned";
      return {
        id: campaign.id,
        source: "CAMPAIGN_MANAGER" as SourceType,
        salesforceUrl: snapshot
          ? auth.user.salesforceInstanceUrl.replace(/\/+$/, "") + "/lightning/r/Campaign/" + snapshot.id + "/view"
          : null,
        name: campaign.name,
        channel: (campaign.channel ?? "EMAIL") as CampaignChannel,
        ownerSalesforceUserId: campaign.ownerSalesforceUserId,
        ownerName: creator?.name ?? "Salesforce user",
        team,
        createdBy: creator?.name ?? "Salesforce user",
        createdByUsername: creator?.username ?? null,
        campaignType: campaign.campaignType ?? snapshot?.type ?? null,
        createdAt: snapshot?.createdAt ?? campaign.createdAt,
        updatedAt: snapshot?.updatedAt ?? campaign.updatedAt,
        contactCount: Math.max(contacts.length, metrics.members),
        associatedAccountIds: [...new Set([
          ...contacts.map((contact) => contact.salesforceAccountId).filter((id): id is string => Boolean(id)),
          ...(snapshot ? [...(salesforceCampaignAccountIds.get(snapshot.id) ?? [])] : []),
        ])],
        accountCount: new Set([
          ...contacts.map((contact) => contact.salesforceAccountId).filter((id): id is string => Boolean(id)),
          ...(snapshot ? [...(salesforceCampaignAccountIds.get(snapshot.id) ?? [])] : []),
        ]).size,
        salesforceMetrics: metrics,
        email: {
          accepted: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "ACCEPTED") : 0,
          failed: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "FAILED") : 0,
          skipped: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "SKIPPED") : 0,
          uncertain: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "UNKNOWN") : 0,
          sending: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "SENDING") : 0,
          notSent: isEmail ? count(contacts, (contact) => contact.emailSendStatus === "NOT_SENT") : 0,
        },
        calling: {
          completed: !isEmail ? count(contacts, (contact) => contact.callStatus === "COMPLETED") : 0,
          failed: !isEmail ? count(contacts, (contact) => contact.callStatus === "FAILED") : 0,
          skipped: !isEmail ? count(contacts, (contact) => contact.callStatus === "SKIPPED") : 0,
          queued: !isEmail ? count(contacts, (contact) => contact.callStatus === "QUEUED") : 0,
          inProgress: !isEmail ? count(contacts, (contact) => contact.callStatus === "IN_PROGRESS") : 0,
          notStarted: !isEmail ? count(contacts, (contact) => contact.callStatus === "NOT_STARTED") : 0,
        },
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        cadence: cadence ? {
          status: cadence.status,
          frequency: cadence.frequency,
          interval: cadence.interval,
          runCount: cadence.runCount,
          maxRuns: cadence.maxRuns,
          nextRunAt: cadence.nextRunAt,
          lastRunAt: cadence.lastRunAt,
          lastRunSummary: cadence.lastRunSummary,
          lastRunError: cadence.lastRunError,
        } : null,
      };
    });

    const externalRows = salesforceCampaigns
      .filter((campaign) => !localSalesforceIds.has(campaign.id))
      .map((campaign) => {
        const owner = users.get(campaign.ownerId);
        const channel = channelFromSalesforceType(campaign.type);
        const metrics = salesforceMetrics(campaign);
        return {
          id: campaign.id,
          source: "SALESFORCE" as SourceType,
          salesforceUrl: auth.user.salesforceInstanceUrl.replace(/\/+$/, "") + "/lightning/r/Campaign/" + campaign.id + "/view",
          name: campaign.name,
          channel,
          ownerSalesforceUserId: campaign.ownerId,
          ownerName: owner?.name ?? campaign.ownerName ?? "Salesforce owner",
          team: owner?.roleName ?? "Unassigned",
          createdBy: campaign.createdByName ?? owner?.name ?? campaign.ownerName ?? "Salesforce user",
          createdByUsername: null,
          campaignType: campaign.type,
          createdAt: campaign.createdAt,
          updatedAt: campaign.updatedAt,
          contactCount: metrics.members,
          associatedAccountIds: [...(salesforceCampaignAccountIds.get(campaign.id) ?? [])],
          accountCount: salesforceCampaignAccountIds.get(campaign.id)?.size ?? 0,
          salesforceMetrics: metrics,
          email: emptyEmailStats(),
          calling: emptyCallingStats(),
          salesforceSyncStatus: "IN_SALESFORCE",
          salesforceCampaignId: campaign.id,
          cadence: null,
        };
      });

    const rowsWithAccountIds = [...localRows, ...externalRows];
    const allAccountIds = [...new Set(rowsWithAccountIds.flatMap((campaign) => campaign.associatedAccountIds))];
    const allSalesforceCampaignIds = [...new Set(rowsWithAccountIds
      .map((campaign) => campaign.salesforceCampaignId)
      .filter((id): id is string => Boolean(id)))];
    let allOpportunityRecords: OpportunityAssociationInput[] = [];
    let opportunityWarning: string | null = null;
    let opportunityTruncated = false;
    try {
      const opportunityResult = await loadSalesforceOpportunities(
        salesforce,
        allAccountIds,
        allSalesforceCampaignIds,
        auth.user.salesforceInstanceUrl,
      );
      allOpportunityRecords = opportunityResult.opportunities;
      opportunityTruncated = opportunityResult.truncated;
      if (opportunityTruncated) {
        opportunityWarning = "The Opportunity query reached the 50,000-record cap. Some campaign opportunity counts may be partial.";
      }
    } catch (error) {
      opportunityWarning = error instanceof Error
        ? error.message
        : "Salesforce Opportunities could not be loaded.";
      log("warn", "Salesforce Opportunity report query failed", {
        salesforceUserId: auth.user.salesforceUserId,
        error: opportunityWarning,
      });
    }

    const opportunitiesByAccount = new Map<string, OpportunityAssociationInput[]>();
    const opportunitiesByCampaign = new Map<string, OpportunityAssociationInput[]>();
    for (const opportunity of allOpportunityRecords) {
      if (opportunity.accountId) {
        const accountItems = opportunitiesByAccount.get(opportunity.accountId) ?? [];
        accountItems.push(opportunity);
        opportunitiesByAccount.set(opportunity.accountId, accountItems);
      }
      if (opportunity.campaignId) {
        const campaignItems = opportunitiesByCampaign.get(opportunity.campaignId) ?? [];
        campaignItems.push(opportunity);
        opportunitiesByCampaign.set(opportunity.campaignId, campaignItems);
      }
    }

    // Keep Account IDs server-side for distinct organisation/team KPI calculations.
    // The same Account in several campaigns is counted once for this report scope.
    const accountIdsByCampaignId = new Map(
      rowsWithAccountIds.map((campaign) => [campaign.id, campaign.associatedAccountIds] as const),
    );

    const allCampaignRows = rowsWithAccountIds.map((campaign) => {
      const candidates = new Map<string, OpportunityAssociationInput>();
      if (campaign.salesforceCampaignId) {
        for (const opportunity of opportunitiesByCampaign.get(campaign.salesforceCampaignId) ?? []) {
          candidates.set(opportunity.id, opportunity);
        }
      }
      for (const accountId of campaign.associatedAccountIds) {
        for (const opportunity of opportunitiesByAccount.get(accountId) ?? []) {
          candidates.set(opportunity.id, opportunity);
        }
      }
      const opportunities = associateCampaignOpportunities(
        campaign.associatedAccountIds,
        campaign.salesforceCampaignId,
        [...candidates.values()],
      );
      const { associatedAccountIds, ...campaignRow } = campaign;
      return {
        ...campaignRow,
        opportunities,
        opportunitySummary: summarizeCampaignOpportunities(opportunities),
      };
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    // Filter choices derive from every user in the authorized Salesforce scope,
    // not only owners who happen to have a locally saved Campaign Manager campaign.
    const owners = [...users.values()]
      .map((owner) => ({ id: owner.id, name: owner.name, team: owner.roleName }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const campaigns = allCampaignRows.filter((campaign) =>
      (!requestedTeam || campaign.team === requestedTeam)
      && (!requestedOwner || campaign.ownerSalesforceUserId === requestedOwner),
    );
    const emailCampaigns = campaigns.filter((campaign) => campaign.channel === "EMAIL");
    const callingCampaigns = campaigns.filter((campaign) => campaign.channel === "CALL");
    const email = {
      accepted: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.accepted, 0),
      failed: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.failed, 0),
      skipped: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.skipped, 0),
      uncertain: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.uncertain, 0),
      sending: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.sending, 0),
      notSent: emailCampaigns.reduce((sum, campaign) => sum + campaign.email.notSent, 0),
    };
    const calling = {
      completed: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.completed, 0),
      failed: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.failed, 0),
      skipped: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.skipped, 0),
      queued: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.queued, 0),
      inProgress: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.inProgress, 0),
      notStarted: callingCampaigns.reduce((sum, campaign) => sum + campaign.calling.notStarted, 0),
    };
    const teamMap = new Map<string, {
      team: string;
      campaigns: number;
      contacts: number;
      emailCampaigns: number;
      callingCampaigns: number;
      opportunities: number;
      openOpportunities: number;
      closedWonOpportunities: number;
      closedLostOpportunities: number;
    }>();
    for (const teamName of teams.filter((name) => !requestedTeam || name === requestedTeam)) {
      teamMap.set(teamName, {
        team: teamName, campaigns: 0, contacts: 0, emailCampaigns: 0, callingCampaigns: 0,
        opportunities: 0, openOpportunities: 0, closedWonOpportunities: 0, closedLostOpportunities: 0,
      });
    }
    for (const campaign of campaigns) {
      const current = teamMap.get(campaign.team) ?? {
        team: campaign.team, campaigns: 0, contacts: 0, emailCampaigns: 0, callingCampaigns: 0,
        opportunities: 0, openOpportunities: 0, closedWonOpportunities: 0, closedLostOpportunities: 0,
      };
      current.campaigns += 1;
      current.contacts += campaign.contactCount;
      current.opportunities += campaign.opportunitySummary.total;
      current.openOpportunities += campaign.opportunitySummary.open;
      current.closedWonOpportunities += campaign.opportunitySummary.closedWon;
      current.closedLostOpportunities += campaign.opportunitySummary.closedLost;
      if (campaign.channel === "EMAIL") current.emailCampaigns += 1;
      else if (campaign.channel === "CALL") current.callingCampaigns += 1;
      teamMap.set(campaign.team, current);
    }

    const scope = auth.access;
    const scopeLabel = scope.level === "ADMIN"
      ? "Entire Salesforce organisation"
      : scope.level === "MANAGER"
        ? (scope.roleName ? scope.roleName + " and subordinate roles" : "Your Salesforce role and subordinate roles")
        : "Your own campaigns";

    return NextResponse.json({
      generatedAt: generatedAt.toISOString(),
      range,
      appliedFilters: { team: requestedTeam, owner: requestedOwner },
      filters: { teams, owners },
      actions: {
        canUpdateStatus: campaignActions.canUpdateStatus,
        canSetEndDate: campaignActions.canSetEndDate,
        statusOptions: campaignActions.statusOptions,
        canDeleteFromSalesforce: campaignActions.canDeleteFromSalesforce,
        isCampaignManagerAdmin: scope.level === "ADMIN",
        warning: campaignActions.warning,
      },
      scope: {
        level: scope.level,
        label: scopeLabel,
        roleName: scope.roleName,
        visibleOwnerCount: scope.visibleOwnerCount,
        allOrg: Boolean(scope.visibility.allOrg),
        warning: scope.warning ?? null,
      },
      sources: {
        campaignManagerCampaignCount: localRows.length,
        salesforceOnlyCampaignCount: externalRows.length,
        salesforceCampaignsAvailable: salesforceCampaignWarning === null,
        warning: salesforceCampaignWarning,
        accountRollupWarning,
        opportunityWarning,
        userMetadataWarning,
      },
      summary: {
        campaignCount: campaigns.length,
        campaignManagerCampaignCount: count(campaigns, (campaign) => campaign.source === "CAMPAIGN_MANAGER"),
        salesforceOnlyCampaignCount: count(campaigns, (campaign) => campaign.source === "SALESFORCE"),
        emailCampaignCount: emailCampaigns.length,
        callingCampaignCount: callingCampaigns.length,
        otherCampaignCount: count(campaigns, (campaign) => campaign.channel === "OTHER"),
        totalContacts: campaigns.reduce((sum, campaign) => sum + campaign.contactCount, 0),
        accountsReachedOut: new Set(campaigns.flatMap((campaign) => accountIdsByCampaignId.get(campaign.id) ?? [])).size,
        campaignAccountAssociations: campaigns.reduce((sum, campaign) => sum + campaign.accountCount, 0),
        totalOpportunities: campaigns.reduce((sum, campaign) => sum + campaign.opportunitySummary.total, 0),
        openOpportunities: campaigns.reduce((sum, campaign) => sum + campaign.opportunitySummary.open, 0),
        closedWonOpportunities: campaigns.reduce((sum, campaign) => sum + campaign.opportunitySummary.closedWon, 0),
        closedLostOpportunities: campaigns.reduce((sum, campaign) => sum + campaign.opportunitySummary.closedLost, 0),
        salesforceResponses: campaigns.reduce((sum, campaign) => sum + campaign.salesforceMetrics.responses, 0),
        salesforceSent: campaigns.reduce((sum, campaign) => sum + campaign.salesforceMetrics.numberSent, 0),
        salesforceSyncedCampaigns: count(campaigns, (campaign) => campaign.source === "CAMPAIGN_MANAGER" && campaign.salesforceSyncStatus === "COMPLETED"),
        salesforcePendingCampaigns: count(campaigns, (campaign) => campaign.source === "CAMPAIGN_MANAGER" && (campaign.salesforceSyncStatus === "PENDING" || campaign.salesforceSyncStatus === "IN_PROGRESS")),
        salesforcePartialCampaigns: count(campaigns, (campaign) => campaign.source === "CAMPAIGN_MANAGER" && campaign.salesforceSyncStatus === "PARTIAL"),
        salesforceFailedCampaigns: count(campaigns, (campaign) => campaign.source === "CAMPAIGN_MANAGER" && campaign.salesforceSyncStatus === "FAILED"),
        activeCadences: count(campaigns, (campaign) => campaign.cadence?.status === "ACTIVE" || campaign.cadence?.status === "RUNNING"),
        pausedCadences: count(campaigns, (campaign) => campaign.cadence?.status === "PAUSED"),
        completedCadences: count(campaigns, (campaign) => campaign.cadence?.status === "COMPLETED"),
      },
      email,
      calling,
      teams: [...teamMap.values()].sort((a, b) => b.contacts - a.contacts || a.team.localeCompare(b.team)),
      campaigns,
      dataNotes: [
        "Campaign register combines local Campaign Manager records with Salesforce Campaign records visible to the signed-in user.",
        "Local Campaign Manager records are de-duplicated against their linked Salesforce Campaign ID.",
        "Salesforce recipients use Campaign.NumberOfContacts plus Campaign.NumberOfLeads; responses and sent counts use Salesforce Campaign summary fields.",
        "Account count is the number of distinct parent Accounts represented by campaign Contact Members; the same Account can count once per campaign.",
        "Campaign opportunities include Salesforce Opportunities whose Primary Campaign Source is the Campaign or whose AccountId matches an Account associated with the Campaign. An Opportunity may appear under multiple campaigns when those campaigns share an Account.",
        "Closed Won and Closed Lost classifications use Salesforce Opportunity IsClosed and IsWon flags, not text matching on custom StageName values.",
        "Email accepted/failed and call queue outcomes are tracked only for sends and calls executed through Campaign Manager. Salesforce-native campaigns do not inherit those local outcomes.",
        "Team names come from the Salesforce UserRole assigned to the campaign owner. Team and owner filters only narrow the authorized owner scope.",
        ...(accountRollupWarning ? ["Salesforce-native Account counts may be incomplete: " + accountRollupWarning] : []),
        ...(opportunityWarning ? ["Opportunity reporting may be incomplete: " + opportunityWarning] : []),
        scope.level === "ADMIN"
          ? "Administrator reports include Salesforce Campaigns available to this user. Grant Campaign View All Records for organisation-wide campaign visibility."
          : scope.level === "MANAGER"
            ? "Manager reports include Salesforce Campaigns owned by the signed-in user's Salesforce role and subordinate roles, subject to Salesforce record sharing."
            : "Standard-user reports include Salesforce Campaigns owned by the signed-in Salesforce user, subject to Salesforce record sharing.",
      ],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Manager reports could not be generated.",
    }, { status: 500 });
  }
}
