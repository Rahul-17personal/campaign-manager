import type { SalesforceAppUser } from "@/lib/auth/user-store";

/**
 * Campaigns are persisted in PostgreSQL even when local Salesforce auth is in
 * memory mode. Mirror the authenticated Salesforce identity into the User
 * table so Campaign.userId has a durable owner and local campaigns survive
 * application restarts.
 */
export async function ensureCampaignDatabaseUser(user: SalesforceAppUser): Promise<string> {
  const { prisma } = await import("@/lib/prisma");
  const stored = await prisma.user.upsert({
    where: { salesforceUserId: user.salesforceUserId },
    create: {
      salesforceUserId: user.salesforceUserId,
      salesforceOrgId: user.salesforceOrgId,
      salesforceUsername: user.salesforceUsername,
      salesforceInstanceUrl: user.salesforceInstanceUrl,
      salesforceAccessToken: user.salesforceAccessToken,
      salesforceRefreshToken: user.salesforceRefreshToken,
      salesforceTokenExpiry: user.salesforceTokenExpiry,
      salesforceScopes: user.salesforceScopes,
      timezone: user.timezone,
    },
    // Do not overwrite a persisted user's refreshed OAuth tokens from the
    // development memory store. Token refresh is owned by user-store.ts.
    update: {},
    select: { id: true },
  });
  return stored.id;
}
