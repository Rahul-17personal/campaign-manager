import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiUser } from "@/lib/auth/api-user";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { sfFields, soqlIn } from "@/lib/salesforce/field-map";
import { evaluateContactEligibility } from "@/lib/campaigns/contact-eligibility";
import { calculateEngagement } from "@/lib/salesforce/engagement";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";

export const runtime = "nodejs";

const requestSchema = z.object({
  channel: z.enum(["email", "call"]),
  contactIds: z.array(z.string().regex(/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/)).min(1).max(MAX_CAMPAIGN_CONTACTS),
  lookbackDays: z.number().int().min(1).max(730).default(90),
}).superRefine((value, context) => {
  if (new Set(value.contactIds).size !== value.contactIds.length) {
    context.addIssue({ code: "custom", message: "Duplicate Contact IDs are not allowed.", path: ["contactIds"] });
  }
});

export async function POST(request: NextRequest) {
  const auth = await apiUser(request, "campaign-eligibility");
  if (auth.response || !auth.user) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "A valid JSON request body is required." }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid eligibility request.", issues: parsed.error.issues }, { status: 400 });
  }

  const { channel, contactIds, lookbackDays } = parsed.data;
  const fields = sfFields.contact;
  const emailField = fields.email;
  const phoneField = fields.phone;
  const mobilePhoneField = fields.mobilePhone;
  const optOutField = fields.optOut ?? "";
  const doNotCallField = fields.doNotCall ?? "";
  const requiredFields = channel === "email"
    ? [emailField, optOutField]
    : [mobilePhoneField, doNotCallField];

  if (requiredFields.some((field) => !field)) {
    return NextResponse.json({
      channel,
      selectedCount: contactIds.length,
      verificationAvailable: false,
      eligibleIds: [],
      excluded: contactIds.map((id) => ({
        id,
        name: "Contact name unavailable",
        reasons: [channel === "email"
          ? "Email address or email opt-out field mapping is unavailable."
          : "MobilePhone or Do Not Call field mapping is unavailable."],
      })),
      message: channel === "email"
        ? "Email eligibility cannot be verified because a required Contact field is not configured."
        : "Calling eligibility cannot be verified because Salesforce MobilePhone or DoNotCall is not configured.",
    }, { headers: { "Cache-Control": "no-store" } });
  }

  try {
    const client = await SalesforceClient.forUser(auth.user.id);
    const describe = await client.describeObject("Contact");
    const available = new Set(describe.fields.map((field) => field.name));
    const missing = requiredFields.filter((field) => !available.has(field));

    if (missing.length) {
      return NextResponse.json({
        channel,
        selectedCount: contactIds.length,
        verificationAvailable: false,
        eligibleIds: [],
        excluded: contactIds.map((id) => ({
          id,
          name: "Contact name unavailable",
          reasons: [`Salesforce field access is missing: ${missing.join(", ")}.`],
        })),
        message: `Eligibility is blocked because this Salesforce user cannot access: ${missing.join(", ")}.`,
      }, { headers: { "Cache-Control": "no-store" } });
    }

    const selectedRecords = new Map<string, SfRecord>();
    const nameField = fields.name;
    // Small batches keep SOQL query URLs bounded for larger manual selections.
    for (let index = 0; index < contactIds.length; index += 100) {
      const batch = contactIds.slice(index, index + 100);
      const selectedFields = channel === "email"
        ? ["Id", nameField, emailField, optOutField]
        : ["Id", nameField, mobilePhoneField, doNotCallField];
      const query = await client.query<SfRecord>(
        `SELECT ${selectedFields.join(", ")} FROM Contact WHERE Id IN ${soqlIn(batch)}`,
      );
      for (const record of query.records) selectedRecords.set(record.Id, record);
    }

    // Use the same activity definition and lookback window as the audience
    // engagement metrics: logged Email, Call, or other Task activity, plus
    // enhanced EmailMessage records linked to the selected Contacts.
    // If the activity query fails, the entire eligibility check fails closed.
    const engagementByContact = await calculateEngagement(client, contactIds, lookbackDays);

    const eligibleIds: string[] = [];
    const excluded: Array<{ id: string; name: string; reasons: string[] }> = [];
    for (const id of contactIds) {
      const record = selectedRecords.get(id);
      if (!record) {
        excluded.push({
          id,
          name: "Contact no longer available",
          reasons: ["Contact is no longer available to this Salesforce user."],
        });
        continue;
      }

      const evaluation = evaluateContactEligibility(channel, {
        email: typeof record[emailField] === "string" ? String(record[emailField]) : "",
        phone: channel === "call" ? "" : (typeof record[phoneField] === "string" ? String(record[phoneField]) : ""),
        mobilePhone: channel === "call" && typeof record[mobilePhoneField] === "string" ? String(record[mobilePhoneField]) : "",
        hasOptedOutOfEmail: typeof record[optOutField] === "boolean" ? Boolean(record[optOutField]) : undefined,
        doNotCall: typeof record[doNotCallField] === "boolean" ? Boolean(record[doNotCallField]) : undefined,
        engaged: Boolean(engagementByContact[id] && (
          engagementByContact[id].emailEngaged
          || engagementByContact[id].callEngaged
          || engagementByContact[id].taskEngaged
        )),
        engagementWindowDays: lookbackDays,
      });
      if (evaluation.eligible) eligibleIds.push(id);
      else excluded.push({
        id,
        name: String(record[nameField] ?? record.Name ?? "Unnamed Contact"),
        reasons: evaluation.reasons,
      });
    }

    return NextResponse.json({
      channel,
      selectedCount: contactIds.length,
      verificationAvailable: true,
      eligibleIds,
      excluded,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Salesforce eligibility verification failed.";
    return NextResponse.json({
      error: "Salesforce eligibility verification failed. No contacts should be emailed or called until the check succeeds.",
      detail: message,
    }, { status: 502 });
  }
}
