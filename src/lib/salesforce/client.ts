import { env } from "@/lib/env";
import { getSalesforceUserById, updateSalesforceUserTokens } from "@/lib/auth/user-store";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";
import { refreshSalesforceToken } from "@/lib/auth/salesforce-oauth";

export type SfRecord = Record<string, unknown> & { Id: string };
export type SalesforceQueryResponse<T> = { records: T[]; totalSize: number; done: boolean; nextRecordsUrl?: string };

export class SalesforceApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | null,
    public readonly details: string,
  ) {
    super(details || `Salesforce API request failed (${status}).`);
    this.name = "SalesforceApiError";
  }
}

function salesforceErrorDetails(status: number, raw: string): SalesforceApiError {
  let code: string | null = null;
  let messages: string[] = [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const entries = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.errorCode === "string") code = code ? code + ", " + record.errorCode : record.errorCode;
      if (typeof record.message === "string" && record.message.trim()) messages.push(record.message.trim());
    }
  } catch {
    if (raw.trim()) messages.push(raw.trim());
  }
  const details = [...new Set(messages)].join(" | ") || `Salesforce API request failed (${status}).`;
  return new SalesforceApiError(status, code, details.slice(0, 1200));
}

export class SalesforceClient {
  private accessToken: string;
  private constructor(private readonly instanceUrl: string, accessToken: string) {
    this.accessToken = accessToken;
  }

  static async forUser(userId: string) {
    const user = await getSalesforceUserById(userId);
    if (!user) throw new Error("UNAUTHENTICATED");
    let token = decryptSecret(user.salesforceAccessToken);
    if (user.salesforceTokenExpiry && user.salesforceTokenExpiry.getTime() < Date.now() + 60_000) {
      if (!user.salesforceRefreshToken) throw new Error("Salesforce session expired. Sign in again.");
      const refreshed = await refreshSalesforceToken(decryptSecret(user.salesforceRefreshToken));
      token = refreshed.access_token;
      await updateSalesforceUserTokens(userId, {
        salesforceAccessToken: encryptSecret(token),
        ...(refreshed.refresh_token ? { salesforceRefreshToken: encryptSecret(refreshed.refresh_token) } : {}),
      });
    }
    return new SalesforceClient(user.salesforceInstanceUrl, token);
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    // Salesforce nextRecordsUrl is returned by Salesforce; reject paths outside the
    // authenticated org origin so a compromised response cannot exfiltrate OAuth tokens.
    const url = new URL(path, this.instanceUrl);
    if (url.origin !== new URL(this.instanceUrl).origin) throw new Error("Unexpected Salesforce pagination URL.");
    const response = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${this.accessToken}`, "Content-Type": "application/json", ...init.headers },
      cache: "no-store",
    });
    if (!response.ok) {
      const raw = await response.text();
      const failure = salesforceErrorDetails(response.status, raw);
      if (response.status === 401) {
        throw new SalesforceApiError(401, failure.code, "Salesforce authorization expired. Please sign in again. " + failure.details);
      }
      throw failure;
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  async query<T extends SfRecord>(soql: string): Promise<SalesforceQueryResponse<T>> {
    return this.request<SalesforceQueryResponse<T>>(`/services/data/${env.SALESFORCE_API_VERSION}/query?q=${encodeURIComponent(soql)}`);
  }

  async queryMore<T extends SfRecord>(nextRecordsUrl: string): Promise<SalesforceQueryResponse<T>> {
    return this.request<SalesforceQueryResponse<T>>(nextRecordsUrl);
  }

  async queryAggregate<T extends Record<string, unknown> = Record<string, unknown>>(
    soql: string,
  ): Promise<{ records: T[]; totalSize: number; done: boolean }> {
    return this.request<{ records: T[]; totalSize: number; done: boolean }>(
      `/services/data/${env.SALESFORCE_API_VERSION}/query?q=${encodeURIComponent(soql)}`,
    );
  }

  async describeObject(objectName: string): Promise<{
    createable?: boolean;
    updateable?: boolean;
    deletable?: boolean;
    fields: Array<{
      name: string;
      label: string;
      type?: string;
      createable?: boolean;
      updateable?: boolean;
      nillable?: boolean;
      length?: number;
      precision?: number;
      scale?: number;
      picklistValues?: Array<{ active: boolean; label: string; value: string; defaultValue?: boolean }>;
      referenceTo?: string[];
    }>;
  }> {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(objectName)) {
      throw new Error("Invalid Salesforce object API name.");
    }
    return this.request(
      `/services/data/${env.SALESFORCE_API_VERSION}/sobjects/${objectName}/describe`,
    );
  }

  async createRecord<T extends { id?: string; success?: boolean; errors?: unknown[] }>(
    objectName: string,
    values: Record<string, unknown>,
  ): Promise<T> {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(objectName)) {
      throw new Error("Invalid Salesforce object API name.");
    }
    return this.request<T>(`/services/data/${env.SALESFORCE_API_VERSION}/sobjects/${objectName}`, {
      method: "POST",
      body: JSON.stringify(values),
    });
  }

  async updateRecord(
    objectName: string,
    recordId: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(objectName)) {
      throw new Error("Invalid Salesforce object API name.");
    }
    if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(recordId)) {
      throw new Error("Invalid Salesforce record ID.");
    }
    await this.request<void>(`/services/data/${env.SALESFORCE_API_VERSION}/sobjects/${objectName}/${recordId}`, {
      method: "PATCH",
      body: JSON.stringify(values),
    });
  }

  async deleteRecord(objectName: string, recordId: string): Promise<void> {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(objectName)) {
      throw new Error("Invalid Salesforce object API name.");
    }
    if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(recordId)) {
      throw new Error("Invalid Salesforce record ID.");
    }
    await this.request<void>(`/services/data/${env.SALESFORCE_API_VERSION}/sobjects/${objectName}/${recordId}`, {
      method: "DELETE",
    });
  }

  async createRecords<T extends { id?: string; success?: boolean; errors?: unknown[] }>(
    objectName: string,
    records: Array<Record<string, unknown>>,
  ): Promise<T[]> {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(objectName)) {
      throw new Error("Invalid Salesforce object API name.");
    }
    if (!records.length) return [];
    return this.request<T[]>(`/services/data/${env.SALESFORCE_API_VERSION}/composite/sobjects`, {
      method: "POST",
      body: JSON.stringify({
        allOrNone: false,
        records: records.map((record) => ({
          attributes: { type: objectName },
          ...record,
        })),
      }),
    });
  }

  async queryAllPages<T extends SfRecord>(soql: string, maxRecords = 5000): Promise<T[]> {
    const first = await this.query<T>(soql);
    const records = [...first.records];
    let next = first.nextRecordsUrl;
    while (next && records.length < maxRecords) {
      const page = await this.request<SalesforceQueryResponse<T>>(next);
      records.push(...page.records);
      next = page.nextRecordsUrl;
    }
    return records.slice(0, maxRecords);
  }
}