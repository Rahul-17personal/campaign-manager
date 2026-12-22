import { NextRequest, NextResponse } from "next/server";
import { apiCampaignUser } from "@/lib/auth/api-user";
import { getLocalCampaign, deleteLocalCampaign, type LocalCampaignContact } from "@/lib/campaigns/storage";
import { SalesforceClient, SalesforceApiError, type SfRecord } from "@/lib/salesforce/client";
import { log } from "@/lib/logger";
import { soqlLiteral } from "@/lib/salesforce/field-map";
import { deriveCampaignAccounts } from "@/lib/campaigns/accounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ campaignId: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-details");
  if (auth.response || !auth.user || !auth.access) return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });

  const { campaignId } = await context.params;
  try {
    const campaign = await getLocalCampaign(
      campaignId,
      auth.user.salesforceOrgId,
      auth.access.visibility,
    );
    if (!campaign) return NextResponse.json({ error: "Campaign was not found." }, { status: 404 });

    const associatedAccounts = deriveCampaignAccounts(campaign.contacts).map((account) => ({
      ...account,
      salesforceUrl: auth.user.salesforceInstanceUrl.replace(/\\/+$/, "")
        + "/lightning/r/Account/" + account.salesforceAccountId + "/view",
    }));
    const contacts = campaign.contacts.map((contact) => ({
      id: contact.salesforceContactId,
      accountId: contact.salesforceAccountId,
      campaignMemberId: contact.salesforceCampaignMemberId,
      name: [contact.firstName, contact.lastName].filter(Boolean).join(" ") || "Unnamed Contact",
      email: contact.email,
      phone: contact.phone,
      mobilePhone: contact.mobilePhone,
      accountName: contact.accountName,
      industry: contact.accountIndustry,
      syncStatus: contact.status,
      failureReason: contact.failureReason,
      emailStatus: contact.emailSendStatus,
      emailSentAt: contact.emailSentAt,
      emailError: contact.emailSendError,
      callStatus: contact.callStatus,
      callAttemptedAt: contact.callAttemptedAt,
      callResult: contact.callResult,
    }));
    const count = (predicate: (contact: LocalCampaignContact) => boolean) =>
      campaign.contacts.filter(predicate).length;

    return NextResponse.json({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel ?? "EMAIL",
        status: campaign.status,
        team: campaign.team,
        campaignType: campaign.campaignType,
        description: String(campaign.salesforceFields?.Description ?? ""),
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        lookbackDays: campaign.lookbackDays,
        filters: campaign.filters,
        regions: campaign.regions,
        industries: campaign.industries,
        countries: campaign.countries,
        states: campaign.states,
        timeZones: campaign.timeZones,
        hqRegions: campaign.hqRegions,
        salesforceSyncStatus: campaign.salesforceSyncStatus,
        salesforceCampaignId: campaign.salesforceCampaignId,
        salesforceAccountSyncStatus: campaign.salesforceAccountSyncStatus ?? "NOT_CHECKED",
        salesforceAccountSyncError: campaign.salesforceAccountSyncError ?? null,
        salesforceAccountMemberCount: campaign.salesforceAccountMemberCount ?? 0,
        salesforceSyncError: campaign.salesforceSyncError,
        salesforceSyncedAt: campaign.salesforceSyncedAt,
        emailSendStatus: campaign.emailSendStatus ?? "NOT_STARTED",
        emailSendStartedAt: campaign.emailSendStartedAt,
        contactCount: contacts.length,
        associatedAccountCount: associatedAccounts.length,
        associatedAccounts,
        emailAcceptedCount: count((contact) => contact.emailSendStatus === "ACCEPTED"),
        emailFailedCount: count((contact) => contact.emailSendStatus === "FAILED"),
        emailSkippedCount: count((contact) => contact.emailSendStatus === "SKIPPED"),
        emailUnknownCount: count((contact) => contact.emailSendStatus === "UNKNOWN" || contact.emailSendStatus === "SENDING"),
        emailReadyCount: count((contact) => contact.emailSendStatus === "NOT_SENT" || contact.emailSendStatus === "FAILED"),
        callReadyCount: count((contact) => contact.callStatus === "NOT_STARTED" || contact.callStatus === "FAILED"),
        callCompletedCount: count((contact) => contact.callStatus === "COMPLETED"),
        callFailedCount: count((contact) => contact.callStatus === "FAILED"),
        callSkippedCount: count((contact) => contact.callStatus === "SKIPPED"),
        contacts,
        callEvents: campaign.orumCallEvents ?? [],
      },
      audit: [],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : "Campaign details could not be loaded.",
    }, { status: 500 });
  }
}


export async function DELETE(request: NextRequest, context: RouteContext) {
  const auth = await apiCampaignUser(request, "campaign-delete");
  if (auth.response || !auth.user || !auth.access) {
    return auth.response ?? NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  if (auth.access.level !== "ADMIN" || !auth.access.visibility.allOrg) {
    return NextResponse.json({ error: "Only Campaign Manager system administrators can delete campaigns." }, { status: 403 });
  }

  const { campaignId } = await context.params;
  let salesforceDeleted = false;
  try {
    const local = await getLocalCampaign(campaignId, auth.user.salesforceOrgId, auth.access.visibility);
    const client = await SalesforceClient.forUser(auth.user.id);
    const describe = await client.describeObject("Campaign");

    if (local?.salesforceCampaignId || !local) {
      if (!describe.deletable) {
        return NextResponse.json({
          error: "Salesforce does not grant this user Delete access to Campaign. Also verify that the Marketing User checkbox is enabled on the Salesforce User record.",
          requirement: "Campaign Delete permission + Marketing User",
        }, { status: 403 });
      }

      // Campaign deletion has an additional Salesforce user-level requirement:
      // the user must be marked as a Marketing User, even if the profile is an admin.
      try {
        const currentUser = await client.query<SfRecord>(
          "SELECT Id, UserPermissionsMarketingUser FROM User WHERE Id = " + soqlLiteral(auth.user.salesforceUserId) + " LIMIT 1",
        );
        if (currentUser.records[0]?.UserPermissionsMarketingUser === false) {
          return NextResponse.json({
            error: "Salesforce blocked campaign deletion because Marketing User is not enabled for this account. In Salesforce Setup, open the user record for " + (auth.user.salesforceUsername ?? "this account") + " and enable the Marketing User checkbox, then retry.",
            requirement: "UserPermissionsMarketingUser = true",
          }, { status: 403 });
        }
      } catch (permissionCheckError) {
        // Let the actual delete request be authoritative if this org restricts reading
        // the user-level checkbox; Salesforce will return its exact DML error below.
        log("warn", "Could not pre-check Salesforce Marketing User flag before campaign delete", {
          salesforceUserId: auth.user.salesforceUserId,
          error: permissionCheckError instanceof Error ? permissionCheckError.message : "Marketing User flag query failed.",
        });
      }
    }

    if (local?.salesforceCampaignId) {
      // A prior attempt or a manual Salesforce action may already have deleted
      // the remote record. Treat ENTITY_IS_DELETED as an idempotent success and
      // finish removing the stale local Campaign Manager record.
      let remoteWasAlreadyDeleted = false;
      try {
        await client.deleteRecord("Campaign", local.salesforceCampaignId);
        salesforceDeleted = true;
      } catch (deleteError) {
        if (!(deleteError instanceof SalesforceApiError) || deleteError.code !== "ENTITY_IS_DELETED") {
          throw deleteError;
        }
        salesforceDeleted = true;
        remoteWasAlreadyDeleted = true;
        log("info", "Salesforce Campaign was already deleted; continuing local cleanup", {
          localCampaignId: local.id,
          salesforceCampaignId: local.salesforceCampaignId,
          salesforceUserId: auth.user.salesforceUserId,
        });
      }

      const deleted = await deleteLocalCampaign(
        local.id,
        auth.user.salesforceOrgId,
        auth.access.visibility,
        auth.user.salesforceUserId,
      );
      if (!deleted) {
        return NextResponse.json({
          error: "The Salesforce Campaign is deleted, but Campaign Manager could not remove its local copy. Refresh and retry local cleanup.",
          salesforceDeleted: true,
        }, { status: 500 });
      }
      return NextResponse.json({
        deleted: true,
        salesforceDeleted: true,
        campaignName: deleted.name,
        message: remoteWasAlreadyDeleted
          ? "The Salesforce Campaign was already deleted. Its stale Campaign Manager record has now been removed."
          : "Campaign deleted from Salesforce and Campaign Manager.",
      });
    }

    if (local) {
      const deleted = await deleteLocalCampaign(
        local.id,
        auth.user.salesforceOrgId,
        auth.access.visibility,
        auth.user.salesforceUserId,
      );
      if (!deleted) return NextResponse.json({ error: "Campaign could not be removed from local storage." }, { status: 500 });
      return NextResponse.json({
        deleted: true,
        salesforceDeleted: false,
        campaignName: deleted.name,
        message: "Unsynced campaign deleted from Campaign Manager. No Salesforce Campaign record was linked to it.",
      });
    }

    if (!/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(campaignId)) {
      return NextResponse.json({ error: "Campaign was not found in Campaign Manager or Salesforce." }, { status: 404 });
    }

    const visible = await client.query<SfRecord>(
      "SELECT Id, Name FROM Campaign WHERE Id = " + soqlLiteral(campaignId) + " LIMIT 1",
    );
    if (!visible.records.length) {
      return NextResponse.json({ error: "Salesforce Campaign was not found or is not visible to this administrator." }, { status: 404 });
    }

    await client.deleteRecord("Campaign", campaignId);
    salesforceDeleted = true;
    return NextResponse.json({
      deleted: true,
      salesforceDeleted: true,
      campaignName: typeof visible.records[0].Name === "string" ? visible.records[0].Name : null,
      message: "Salesforce Campaign deleted.",
    });
  } catch (error) {
    const salesforceError = error instanceof SalesforceApiError ? error : null;
    const code = salesforceError?.code ?? null;
    let message = error instanceof Error ? error.message : "Campaign could not be deleted.";
    let status = salesforceError && salesforceError.status >= 400 && salesforceError.status < 500
      ? salesforceError.status
      : 502;

    if (code === "INSUFFICIENT_ACCESS_OR_READONLY" || code === "INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY") {
      message = "Salesforce rejected the delete. Confirm that the connected user has the Marketing User checkbox enabled, Campaign Delete permission, and access to this Campaign. Salesforce detail: " + message;
      status = 403;
    } else if (code === "DELETE_FAILED" || code === "CANNOT_DELETE_ENTITY") {
      message = "Salesforce cannot delete this Campaign while a dependent record or marketing asset still references it. Remove the dependency in Salesforce and retry. Salesforce detail: " + message;
      status = 409;
    } else if (code === "ENTITY_IS_DELETED") {
      message = "This Salesforce Campaign is already deleted. Refresh the Reports page; if a local copy remains, contact the administrator to clean up the stale Campaign Manager record.";
      status = 404;
    }

    log("error", "Campaign deletion failed", {
      campaignId,
      salesforceDeleted,
      salesforceStatus: salesforceError?.status ?? null,
      salesforceErrorCode: code,
      error: error instanceof Error ? error.message : "Unknown campaign deletion error.",
    });

    return NextResponse.json({
      error: message,
      salesforceErrorCode: code,
      salesforceDeleted,
    }, { status });
  }
}
