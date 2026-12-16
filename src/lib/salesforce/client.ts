import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import { refreshSalesforceToken } from "@/lib/auth/salesforce-oauth";

export type SfRecord = Record<string, unknown> & { Id: string };
type QueryResponse<T> = { records: T[]; totalSize: number; done: boolean; nextRecordsUrl?: string };

export class SalesforceClient {
  private accessToken: string;
  private constructor(private readonly instanceUrl: string, accessToken: string, private readonly userId: string) {
    this.accessToken = accessToken;
  }

  static async forUser(userId: string) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error("UNAUTHENTICATED");
    let token = decryptSecret(user.salesforceAccessToken);
    if (user.salesforceTokenExpiry && user.salesforceTokenExpiry.getTime() < Date.now() + 60_000) {
      if (!user.salesforceRefreshToken) throw new Error("Salesforce session expired. Sign in again.");
      const refreshed = await refreshSalesforceToken(decryptSecret(user.salesforceRefreshToken));
      token = refreshed.access_token;
      await prisma.user.update({
        where: { id: userId },
        data: {
          salesforceAccessToken: encryptSecret(token),
          salesforceTokenExpiry: refreshed.issued_at ? new Date(Number(refreshed.issued_at)) : null,
          ...(refreshed.refresh_token ? { salesforceRefreshToken: encryptSecret(refreshed.refresh_token) } : {}),
        },
      });
    }
    return new SalesforceClient(user.salesforceInstanceUrl, token, userId);
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(new URL(path, this.instanceUrl), {
      ...init,
      headers: { Authorization: `Bearer ${this.accessToken}`, "Content-Type": "application/json", ...init.headers },
      cache: "no-store",
    });
    if (response.status === 401) throw new Error("Salesforce authorization expired. Please sign in again.");
    if (response.status === 403) throw new Error("Salesforce denied this query. Check your object and field permissions.");
    if (!response.ok) throw new Error(`Salesforce API error (${response.status}): ${(await response.text()).slice(0, 400)}`);
    return response.json() as Promise<T>;
  }

  async query<T extends SfRecord>(soql: string): Promise<QueryResponse<T>> {
    return this.request<QueryResponse<T>>(`/services/data/${env.SALESFORCE_API_VERSION}/query?q=${encodeURIComponent(soql)}`);
  }

  async queryAllPages<T extends SfRecord>(soql: string, maxRecords = 5000): Promise<T[]> {
    const first = await this.query<T>(soql);
    const records = [...first.records];
    let next = first.nextRecordsUrl;
    while (next && records.length < maxRecords) {
      const page = await this.request<QueryResponse<T>>(next);
      records.push(...page.records);
      next = page.nextRecordsUrl;
    }
    return records.slice(0, maxRecords);
  }
}