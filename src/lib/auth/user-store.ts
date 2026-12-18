import { env } from "@/lib/env";

export type SalesforceAppUser = {
  id: string;
  salesforceUserId: string;
  salesforceOrgId: string | null;
  salesforceUsername: string | null;
  salesforceInstanceUrl: string;
  salesforceAccessToken: string;
  salesforceRefreshToken: string | null;
  salesforceTokenExpiry: Date | null;
  salesforceScopes: string[];
  timezone: string;
};

type SalesforceUserInput = Omit<SalesforceAppUser, "id">;

type LocalStoreGlobal = typeof globalThis & {
  __campaignManagerLocalUsers?: Map<string, SalesforceAppUser>;
};

const storeGlobal = globalThis as LocalStoreGlobal;
const localUsers = storeGlobal.__campaignManagerLocalUsers ?? new Map<string, SalesforceAppUser>();
storeGlobal.__campaignManagerLocalUsers = localUsers;

export function isMemoryAuthMode() {
  return env.LOCAL_AUTH_MODE === "memory";
}

export async function saveSalesforceUser(input: SalesforceUserInput): Promise<SalesforceAppUser> {
  if (isMemoryAuthMode()) {
    const existing = localUsers.get(input.salesforceUserId);
    const user: SalesforceAppUser = {
      ...input,
      id: existing?.id ?? `local-${input.salesforceUserId}`,
    };
    localUsers.set(input.salesforceUserId, user);
    return user;
  }

  const { prisma } = await import("@/lib/prisma");
  return prisma.user.upsert({
    where: { salesforceUserId: input.salesforceUserId },
    create: input,
    update: {
      salesforceOrgId: input.salesforceOrgId,
      salesforceUsername: input.salesforceUsername,
      salesforceInstanceUrl: input.salesforceInstanceUrl,
      salesforceAccessToken: input.salesforceAccessToken,
      ...(input.salesforceRefreshToken ? { salesforceRefreshToken: input.salesforceRefreshToken } : {}),
      salesforceTokenExpiry: input.salesforceTokenExpiry,
      salesforceScopes: input.salesforceScopes,
      timezone: input.timezone,
    },
  });
}

export async function getSalesforceUserById(id: string): Promise<SalesforceAppUser | null> {
  if (isMemoryAuthMode()) {
    for (const user of localUsers.values()) {
      if (user.id === id) return user;
    }
    return null;
  }
  const { prisma } = await import("@/lib/prisma");
  return prisma.user.findUnique({ where: { id } });
}

export async function getSalesforceUserBySalesforceUserId(salesforceUserId: string): Promise<SalesforceAppUser | null> {
  if (isMemoryAuthMode()) {
    return localUsers.get(salesforceUserId) ?? null;
  }
  const { prisma } = await import("@/lib/prisma");
  return prisma.user.findUnique({ where: { salesforceUserId } });
}

export async function updateSalesforceUserTokens(
  id: string,
  tokens: { salesforceAccessToken: string; salesforceRefreshToken?: string | null },
): Promise<void> {
  if (isMemoryAuthMode()) {
    for (const [salesforceUserId, user] of localUsers.entries()) {
      if (user.id !== id) continue;
      localUsers.set(salesforceUserId, {
        ...user,
        salesforceAccessToken: tokens.salesforceAccessToken,
        ...(tokens.salesforceRefreshToken ? { salesforceRefreshToken: tokens.salesforceRefreshToken } : {}),
      });
      return;
    }
    throw new Error("Local Salesforce session was not found. Sign in again.");
  }

  const { prisma } = await import("@/lib/prisma");
  await prisma.user.update({
    where: { id },
    data: {
      salesforceAccessToken: tokens.salesforceAccessToken,
      ...(tokens.salesforceRefreshToken ? { salesforceRefreshToken: tokens.salesforceRefreshToken } : {}),
    },
  });
}
