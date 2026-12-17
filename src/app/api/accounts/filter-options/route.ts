import { NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { SalesforceClient } from "@/lib/salesforce/client";
import { sfFields } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const FIELD = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;

export async function GET(request: Request) {
  const auth = await apiUser(request, "account-filter-options");
  if (auth.response || !auth.user) return auth.response;

  try {
    const countryField = sfFields.account.region;
    if (!FIELD.test(countryField)) throw new Error("Invalid Salesforce country field mapping.");

    const client = await SalesforceClient.forUser(auth.user.id);
    // Use Salesforce's distinct Account country values rather than a hard-coded
    // country list or the first page of Accounts.
    const result = await client.queryAggregate<Record<string, unknown>>(
      `SELECT ${countryField} FROM Account
       WHERE ${countryField} != null
       GROUP BY ${countryField}
       ORDER BY ${countryField}`,
    );
    const countries = [...new Set(
      result.records
        .map((record) => String(record[countryField] ?? "").trim())
        .filter(Boolean),
    )];

    return NextResponse.json(
      { countries },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load Account countries.";
    log("error", "Account country options failed", { error: message });
    return NextResponse.json(
      { error: message === "Salesforce authorization expired. Please sign in again."
        ? message
        : "Could not load Country options from Salesforce. Check access to the configured Account country field." },
      { status: 502 },
    );
  }
}
