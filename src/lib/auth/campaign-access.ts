import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn, soqlLiteral } from "@/lib/salesforce/field-map";
import type { SalesforceAppUser } from "@/lib/auth/user-store";
import { log } from "@/lib/logger";

export const CAMPAIGN_MANAGER_ADMIN_PERMISSION_SET = "Campaign_Manager_Admin";

const ADMIN_PROFILE_NAMES = new Set([
  "system administrator",
  "super admin",
  "super administrator",
]);

export function isCampaignManagerAdminProfile(profileName: string | null | undefined): boolean {
  return ADMIN_PROFILE_NAMES.has((profileName ?? "").trim().replace(/\\s+/g, " ").toLowerCase());
}

async function hasSalesforceAdminProfile(client: SalesforceClient, userId: string): Promise<boolean> {
  try {
    const users = await client.queryAllPages<SfRecord>(
      "SELECT Id, Profile.Name FROM User WHERE Id = " + soqlLiteral(userId) + " LIMIT 1",
      1,
    );
    const profile = users[0]?.Profile;
    const profileName = profile && typeof profile === "object"
      ? stringField(profile as SfRecord, "Name")
      : null;
    return isCampaignManagerAdminProfile(profileName);
  } catch (error) {
    // Profile lookup failure does not grant admin; the dedicated Permission Set
    // check still runs after this helper returns false.
    log("warn", "Salesforce administrator profile could not be verified", {
      salesforceUserId: userId,
      error: error instanceof Error ? error.message : "Salesforce Profile lookup failed.",
    });
    return false;
  }
}

export type SalesforceRoleNode = { id: string; parentRoleId: string | null };

/** Returns descendant roles only; same-role peers are deliberately excluded. */
export function collectDescendantRoleIds(roles: SalesforceRoleNode[], rootRoleId: string): string[] {
  const children = new Map<string, string[]>();
  for (const role of roles) {
    if (!role.parentRoleId) continue;
    const siblings = children.get(role.parentRoleId) ?? [];
    siblings.push(role.id);
    children.set(role.parentRoleId, siblings);
  }

  const descendants: string[] = [];
  const visited = new Set<string>([rootRoleId]);
  const queue = [rootRoleId];
  while (queue.length) {
    const parentId = queue.shift() as string;
    for (const childId of children.get(parentId) ?? []) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      descendants.push(childId);
      queue.push(childId);
    }
  }
  return descendants;
}

export type CampaignVisibilityScope = {
  ownerSalesforceUserIds: string[];
  allOrg?: boolean;
};

export type CampaignAccessContext = {
  level: "ADMIN" | "MANAGER" | "USER";
  label: string;
  roleId: string | null;
  roleName: string | null;
  ownerSalesforceUserIds: string[];
  visibleOwnerCount: number;
  visibility: CampaignVisibilityScope;
  resolvedAt: string;
  warning?: string;
};

type CachedAccess = { expiresAt: number; value: CampaignAccessContext };
type AccessCacheGlobal = typeof globalThis & { __campaignManagerAccessCache?: Map<string, CachedAccess> };
const cacheGlobal = globalThis as AccessCacheGlobal;
const accessCache = cacheGlobal.__campaignManagerAccessCache ?? new Map<string, CachedAccess>();
cacheGlobal.__campaignManagerAccessCache = accessCache;
const CACHE_TTL_MS = 30_000;

function ownOnly(user: SalesforceAppUser, warning?: string): CampaignAccessContext {
  const owners = [user.salesforceUserId];
  return {
    level: "USER",
    label: "My campaigns",
    roleId: null,
    roleName: null,
    ownerSalesforceUserIds: owners,
    visibleOwnerCount: owners.length,
    visibility: { ownerSalesforceUserIds: owners },
    resolvedAt: new Date().toISOString(),
    ...(warning ? { warning } : {}),
  };
}

function stringField(record: SfRecord, field: string): string | null {
  const value = record[field];
  return typeof value === "string" && value.length ? value : null;
}

async function hasAdminPermission(client: SalesforceClient, userId: string): Promise<boolean> {
  const base = "SELECT Id, ExpirationDate, IsActive FROM PermissionSetAssignment"
    + " WHERE AssigneeId = " + soqlLiteral(userId)
    + " AND PermissionSet.Name = " + soqlLiteral(CAMPAIGN_MANAGER_ADMIN_PERMISSION_SET)
    + " AND IsActive = true"
    + " AND (ExpirationDate = NULL OR ExpirationDate >= TODAY)";

  try {
    // IsRevoked is only exposed when Salesforce User Access Policies are enabled.
    const assignments = await client.queryAllPages<SfRecord>(
      base.replace("SELECT Id, ExpirationDate, IsActive", "SELECT Id, ExpirationDate, IsActive, IsRevoked")
        + " AND IsRevoked = false",
      20,
    );
    return assignments.length > 0;
  } catch (withRevokedError) {
    const revokedQueryMessage = withRevokedError instanceof Error ? withRevokedError.message : String(withRevokedError);
    const revokedFieldUnsupported = /IsRevoked/i.test(revokedQueryMessage)
      && /(INVALID_FIELD|No such column|does not exist|not supported|not available)/i.test(revokedQueryMessage);
    if (!revokedFieldUnsupported) {
      log("warn", "Campaign Manager admin permission could not be verified; using hierarchy scope", {
        salesforceUserId: userId,
        error: revokedQueryMessage,
      });
      return false;
    }

    try {
      // In orgs without User Access Policies, IsRevoked is not queryable.
      // IsActive and ExpirationDate still verify an active, non-expired assignment.
      const assignments = await client.queryAllPages<SfRecord>(base, 20);
      return assignments.length > 0;
    } catch (error) {
      log("warn", "Campaign Manager admin permission could not be verified; using hierarchy scope", {
        salesforceUserId: userId,
        error: error instanceof Error ? error.message : "PermissionSetAssignment query failed.",
        revokedFieldQueryError: revokedQueryMessage,
      });
      return false;
    }
  }
}

async function resolveFromSalesforce(user: SalesforceAppUser): Promise<CampaignAccessContext> {
  const client = await SalesforceClient.forUser(user.id);

  if (await hasSalesforceAdminProfile(client, user.salesforceUserId)
    || await hasAdminPermission(client, user.salesforceUserId)) {
    if (!user.salesforceOrgId) return ownOnly(user, "Salesforce organisation ID is unavailable; organisation-wide access is disabled.");
    const owners = [user.salesforceUserId];
    return {
      level: "ADMIN",
      label: "Entire organisation",
      roleId: null,
      roleName: "Campaign Manager Administrator",
      ownerSalesforceUserIds: owners,
      visibleOwnerCount: 0,
      visibility: { ownerSalesforceUserIds: owners, allOrg: true },
      resolvedAt: new Date().toISOString(),
    };
  }

  try {
    const currentUsers = await client.queryAllPages<SfRecord>(
      "SELECT Id, UserRoleId, UserRole.Name FROM User WHERE Id = " + soqlLiteral(user.salesforceUserId) + " LIMIT 1",
      1,
    );
    const roleId = currentUsers[0] ? stringField(currentUsers[0], "UserRoleId") : null;
    const relatedRole = currentUsers[0]?.UserRole;
    const roleName = relatedRole && typeof relatedRole === "object"
      ? stringField(relatedRole as SfRecord, "Name")
      : null;

    if (!roleId) return ownOnly(user);

    const roles = await client.queryAllPages<SfRecord>(
      "SELECT Id, ParentRoleId, Name FROM UserRole",
      10_000,
    );
    if (roles.length >= 10_000) throw new Error("Salesforce role hierarchy exceeds the supported read limit; access restricted to the current user.");
    const roleNodes: SalesforceRoleNode[] = roles.flatMap((role) => {
      const id = stringField(role, "Id");
      return id ? [{ id, parentRoleId: stringField(role, "ParentRoleId") }] : [];
    });
    const descendants = collectDescendantRoleIds(roleNodes, roleId);

    const owners = new Set<string>([user.salesforceUserId]);
    // Same-role peers are intentionally excluded. Visibility is the signed-in user
    // plus users assigned to descendant roles only.
    const roleIds = descendants;
    for (let offset = 0; offset < roleIds.length; offset += 100) {
      const batch = roleIds.slice(offset, offset + 100);
      const roleUsers = await client.queryAllPages<SfRecord>(
        "SELECT Id, UserRoleId FROM User WHERE UserRoleId IN " + soqlIn(batch),
        10_000,
      );
      if (roleUsers.length >= 10_000) throw new Error("Salesforce subordinate user results exceed the supported read limit; access restricted to the current user.");
      for (const roleUser of roleUsers) {
        const ownerId = stringField(roleUser, "Id");
        if (ownerId) owners.add(ownerId);
      }
    }

    const ownerSalesforceUserIds = [...owners];
    const level = descendants.length > 0 ? "MANAGER" : "USER";
    return {
      level,
      label: level === "MANAGER" ? "My role and subordinate roles" : "My campaigns",
      roleId,
      roleName,
      ownerSalesforceUserIds,
      visibleOwnerCount: ownerSalesforceUserIds.length,
      visibility: { ownerSalesforceUserIds },
      resolvedAt: new Date().toISOString(),
      ...(level === "MANAGER" && ownerSalesforceUserIds.length === 1
        ? { warning: "Subordinate roles exist, but Salesforce returned no subordinate users. Check user visibility and View Roles and Role Hierarchy permissions." }
        : {}),
    };
  } catch (error) {
    log("warn", "Salesforce role hierarchy could not be resolved; restricting Campaign Manager access to the current user", {
      salesforceUserId: user.salesforceUserId,
      error: error instanceof Error ? error.message : "Salesforce hierarchy query failed.",
    });
    return ownOnly(user, "Salesforce hierarchy access could not be verified. Only your own campaigns are visible.");
  }
}

export async function resolveCampaignAccess(user: SalesforceAppUser): Promise<CampaignAccessContext> {
  const key = (user.salesforceOrgId ?? "unknown-org") + ":" + user.salesforceUserId;
  const cached = accessCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  try {
    const value = await resolveFromSalesforce(user);
    accessCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  } catch (error) {
    log("warn", "Campaign Manager access resolution failed; restricting access to the current user", {
      salesforceUserId: user.salesforceUserId,
      error: error instanceof Error ? error.message : "Access resolution failed.",
    });
    const value = ownOnly(user, "Access scope could not be verified. Only your own campaigns are visible.");
    accessCache.set(key, { value, expiresAt: Date.now() + 15_000 });
    return value;
  }
}

export function clearCampaignAccessCache(salesforceOrgId: string | null, salesforceUserId: string) {
  accessCache.delete((salesforceOrgId ?? "unknown-org") + ":" + salesforceUserId);
}
