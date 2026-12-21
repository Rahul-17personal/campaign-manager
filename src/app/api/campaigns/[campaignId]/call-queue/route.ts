import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, updateLocalCampaign } from "@/lib/campaigns/storage";
import { validateCallCampaignSelection } from "@/lib/campaigns/validate-call-selection";
import { SalesforceClient } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";

export const runtime = "nodejs";
type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-call-queue");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const { campaignId } = await context.params;

  try {
    const campaign = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });
    if ((campaign.channel ?? "EMAIL") !== "CALL") {
      return NextResponse.json({ error: "This is not a calling campaign." }, { status: 409 });
    }
    if (campaign.salesforceSyncStatus !== "COMPLETED" || !campaign.salesforceCampaignId) {
      return NextResponse.json({ error: "Sync this calling campaign to Salesforce before opening its dial queue." }, { status: 409 });
    }

    const client = await SalesforceClient.forUser(auth.user.id);
    const validation = await validateCallCampaignSelection(
      client,
      campaign.contacts.map((contact) => contact.salesforceContactId),
      campaign.lookbackDays,
    );
    const eligibleById = new Map(validation.eligibleContacts.map((contact) => [contact.salesforceContactId, contact]));
    const excludedById = new Map(validation.excluded.map((contact) => [contact.id, contact]));

    const updated = await updateLocalCampaign(
      campaign.id,
      auth.user.salesforceOrgId,
      auth.access.visibility,
      (current) => ({
        ...current,
        contacts: current.contacts.map((contact) => {
          const excluded = excludedById.get(contact.salesforceContactId);
          const fresh = eligibleById.get(contact.salesforceContactId);
          if (excluded) {
            return {
              ...contact,
              callStatus: contact.callStatus === "COMPLETED" ? "COMPLETED" : "SKIPPED",
              callResult: excluded.reasons.join(" ").slice(0, 800),
            };
          }
          if (fresh) {
            return {
              ...contact,
              mobilePhone: fresh.mobilePhone,
              callStatus: contact.callStatus === "SKIPPED" ? "NOT_STARTED" : contact.callStatus,
              callResult: contact.callStatus === "SKIPPED" ? null : contact.callResult,
            };
          }
          return contact;
        }),
      }),
    );
    if (!updated) throw new Error("Calling campaign disappeared from local storage.");

    const contacts = validation.eligibleContacts
      .map((contact) => {
        const saved = updated.contacts.find((item) => item.salesforceContactId === contact.salesforceContactId);
        return {
          id: contact.salesforceContactId,
          name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
          accountName: contact.accountName,
          email: contact.email,
          mobilePhone: contact.mobilePhone,
          status: saved?.callStatus ?? "NOT_STARTED",
          result: saved?.callResult ?? null,
        };
      })
      .filter((contact) => contact.status !== "COMPLETED" && contact.status !== "IN_PROGRESS");

    return NextResponse.json({
      campaign: {
        id: updated.id,
        name: updated.name,
        salesforceCampaignId: updated.salesforceCampaignId,
        lookbackDays: updated.lookbackDays,
      },
      totalCount: updated.contacts.length,
      readyCount: contacts.filter((contact) => contact.status === "NOT_STARTED" || contact.status === "FAILED").length,
      completedCount: updated.contacts.filter((contact) => contact.callStatus === "COMPLETED").length,
      failedCount: (updated.orumCallEvents ?? []).filter((event) => event.status === "FAILED").length,
      excluded: validation.excluded,
      contacts,
      callHistory: (updated.orumCallEvents ?? [])
        .filter((event) => event.status === "COMPLETED" || event.status === "FAILED")
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .slice(0, 50)
        .map((event) => ({
          eventKey: event.eventKey,
          contactId: event.salesforceContactId,
          contactName: [updated.contacts.find((item) => item.salesforceContactId === event.salesforceContactId)?.firstName,
            updated.contacts.find((item) => item.salesforceContactId === event.salesforceContactId)?.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
          occurredAt: event.occurredAt,
          disposition: event.disposition,
          durationSeconds: event.durationSeconds,
          salesforceTaskId: event.salesforceTaskId,
          status: event.status,
          error: event.error,
        })),
      message: validation.excluded.length
        ? `Calling eligibility was refreshed. ${validation.excluded.length} Contact(s) were excluded from the current queue.`
        : "Calling eligibility was refreshed. All saved Contacts still have a callable mobile number.",
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Calling queue could not be refreshed.";
    log("error", "Calling queue validation failed", {
      salesforceUserId: auth.user.salesforceUserId,
      campaignId,
      error: message,
    });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
