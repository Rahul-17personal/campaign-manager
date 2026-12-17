import { NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { SalesforceClient } from "@/lib/salesforce/client";
import { sfFields, soqlIn } from "@/lib/salesforce/field-map";
import { log } from "@/lib/logger";

export const runtime = "nodejs";

const FIELD = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;

export async function GET(request: Request) {
  const auth = await apiUser(request, "account-filter-options");
  if (auth.response || !auth.user) return auth.response;

  try {
    const fields = {
      countries: sfFields.account.region,
      states: sfFields.account.state,
      timeZones: sfFields.account.timeZone,
      hqRegions: sfFields.account.hqRegion,
    };
    for (const field of Object.values(fields)) {
      if (!FIELD.test(field)) throw new Error("Invalid Salesforce Account filter field mapping.");
    }

    const client = await SalesforceClient.forUser(auth.user.id);

    const url = new URL(request.url);
    const selectedCountries = [...new Set(url.searchParams.getAll("country").map((value) => value.trim()).filter(Boolean))];
    const countryConstraint = selectedCountries.length
      ? ` AND ${fields.countries} IN ${soqlIn(selectedCountries)}`
      : "";

    async function getDistinctValues(field: string, restrictToCountry = false) {
      const result = await client.queryAggregate<Record<string, unknown>>(
        `SELECT ${field} FROM Account
         WHERE ${field} != null${restrictToCountry ? countryConstraint : ""}
         GROUP BY ${field}
         ORDER BY ${field}`,
      );
      return [...new Set(
        result.records
          .map((record) => String(record[field] ?? "").trim())
          .filter(Boolean),
      )];
    }

    // Fetch full-org distinct values, not only options present in the first
    // 100 Account rows loaded into the browser.
    const [countries, states, timeZones, hqRegions] = await Promise.all([
      getDistinctValues(fields.countries),
      getDistinctValues(fields.states, true),
      getDistinctValues(fields.timeZones, true),
      getDistinctValues(fields.hqRegions, true),
    ]);

    return NextResponse.json(
      { countries, states, timeZones, hqRegions },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load Account filter options.";
    log("error", "Account filter options failed", { error: message });
    return NextResponse.json(
      { error: message === "Salesforce authorization expired. Please sign in again."
        ? message
        : "Could not load Account filter options from Salesforce. Check access to the configured Country, State, Time Zone and HQ Region fields." },
      { status: 502 },
    );
  }
}
