import { env } from "@/lib/env";
import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlLiteral } from "@/lib/salesforce/field-map";
import type { LocalCampaign } from "@/lib/campaigns/storage";
import type { OrumCallDisposition } from "@/lib/orum/webhook";
import { buildOrumTaskDescription } from "@/lib/orum/webhook";

const API_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:__c)?$/;

function configuredField(value: string) {
  if (!value) return null;
  if (!API_NAME.test(value)) throw new Error("Invalid Orum Salesforce Task field mapping.");
  return value;
}

function availablePicklistValue(
  field: { picklistValues?: Array<{ active: boolean; value: string; defaultValue?: boolean }> } | undefined,
  preferred: string,
) {
  const values = (field?.picklistValues ?? []).filter((item) => item.active);
  return values.find((item) => item.value.toLowerCase() === preferred.toLowerCase())?.value
    ?? values.find((item) => item.defaultValue)?.value
    ?? values[0]?.value;
}

function soqlDateTime(date: Date) {
  return date.toISOString();
}

export async function logOrumCallToSalesforce(
  client: SalesforceClient,
  campaign: LocalCampaign,
  call: OrumCallDisposition,
): Promise<{ taskId: string; created: boolean }> {
  const describe = await client.describeObject("Task");
  const byName = new Map(describe.fields.map((field) => [field.name, field]));
  const required = ["Subject", "WhoId", "Status"];
  const unavailable = required.filter((name) => !byName.get(name)?.createable);
  if (unavailable.length) {
    throw new Error("Your Salesforce user cannot create completed call Tasks. Missing create access: " + unavailable.join(", "));
  }

  // Orum's native Salesforce integration writes call Tasks with "[Orum]" in
  // Subject. Reuse that activity when it already exists, instead of duplicating it.
  if (byName.get("WhoId")?.name && byName.get("Subject")?.name && byName.get("CreatedDate")) {
    const occurred = new Date(call.occurredAt);
    const from = new Date(occurred.getTime() - 10 * 60 * 1000);
    const through = new Date(occurred.getTime() + 30 * 60 * 1000);
    const selected = ["Id", "Subject", "CreatedDate", "WhoId"];
    if (byName.has("CallDisposition")) selected.push("CallDisposition");
    if (byName.has("CallDurationInSeconds")) selected.push("CallDurationInSeconds");
    const existing = await client.query<SfRecord>(
      `SELECT ${selected.join(", ")} FROM Task
       WHERE WhoId = ${soqlLiteral(call.salesforceContactId)}
         AND Subject LIKE '%[Orum]%'
         AND CreatedDate >= ${soqlLiteral(soqlDateTime(from))}
         AND CreatedDate <= ${soqlLiteral(soqlDateTime(through))}
       ORDER BY CreatedDate DESC LIMIT 25`,
    );
    const duplicate = existing.records.find((task) => {
      const existingDisposition = typeof task.CallDisposition === "string" ? task.CallDisposition.trim().toLowerCase() : "";
      const expectedDisposition = call.disposition.trim().toLowerCase();
      const durationMatches = typeof task.CallDurationInSeconds !== "number"
        || call.durationSeconds === null
        || Number(task.CallDurationInSeconds) === call.durationSeconds;
      return (!existingDisposition || existingDisposition === expectedDisposition) && durationMatches;
    });
    if (duplicate && typeof duplicate.Id === "string") {
      return { taskId: duplicate.Id, created: false };
    }
  }

  const completedStatus = (byName.get("Status")?.picklistValues ?? [])
    .find((item) => item.active && item.value.toLowerCase() === "completed")?.value;
  if (!completedStatus) {
    throw new Error("Salesforce Task Status must contain an active Completed value so Orum calls are logged as completed activities.");
  }

  const values: Record<string, unknown> = {
    Subject: ("[Orum] " + campaign.name + " — " + call.disposition).slice(0, 255),
    WhoId: call.salesforceContactId,
    Status: completedStatus,
  };
  const taskType = availablePicklistValue(byName.get("Type"), "Call");
  if (byName.get("Type")?.createable && taskType) values.Type = taskType;
  const callType = availablePicklistValue(byName.get("CallType"), call.direction?.toLowerCase().includes("inbound") ? "Inbound" : "Outbound");
  if (byName.get("CallType")?.createable && callType) values.CallType = callType;
  if (byName.get("CallDisposition")?.createable) values.CallDisposition = call.disposition.slice(0, 255);
  if (byName.get("CallDurationInSeconds")?.createable && call.durationSeconds !== null) {
    values.CallDurationInSeconds = call.durationSeconds;
  }
  if (byName.get("ActivityDate")?.createable) values.ActivityDate = call.occurredAt.slice(0, 10);
  if (byName.get("WhoId")?.createable && campaign.ownerSalesforceUserId && byName.get("OwnerId")?.createable) {
    values.OwnerId = campaign.ownerSalesforceUserId;
  }
  if (byName.get("WhatId")?.createable && call.salesforceAccountId && byName.get("WhatId")?.referenceTo?.includes("Account")) {
    values.WhatId = call.salesforceAccountId;
  }
  if (byName.get("Description")?.createable) {
    const description = buildOrumTaskDescription({
      campaignName: campaign.name,
      disposition: call.disposition,
      durationSeconds: call.durationSeconds,
      occurredAt: call.occurredAt,
      direction: call.direction,
      notes: call.notes,
      objections: call.objections,
      recordingUrl: call.recordingUrl,
      transcript: call.transcript,
      eventKey: call.eventKey,
    });
    const maxLength = byName.get("Description")?.length ?? 32000;
    values.Description = description.slice(0, maxLength);
  }

  const recordingField = configuredField(env.ORUM_TASK_RECORDING_FIELD);
  if (recordingField && call.recordingUrl) {
    if (!byName.get(recordingField)?.createable) {
      throw new Error("Configured Orum recording field " + recordingField + " is not createable on Task.");
    }
    values[recordingField] = call.recordingUrl;
  }

  const campaignField = configuredField(env.ORUM_TASK_CAMPAIGN_FIELD);
  if (campaignField && campaign.salesforceCampaignId) {
    if (!byName.get(campaignField)?.createable) {
      throw new Error("Configured Orum campaign field " + campaignField + " is not createable on Task.");
    }
    values[campaignField] = campaign.salesforceCampaignId;
  }

  const objectionsField = configuredField(env.ORUM_TASK_OBJECTIONS_FIELD);
  if (objectionsField && call.objections) {
    if (!byName.get(objectionsField)?.createable) {
      throw new Error("Configured Orum objections field " + objectionsField + " is not createable on Task.");
    }
    const maxLength = byName.get(objectionsField)?.length ?? 32000;
    values[objectionsField] = call.objections.slice(0, maxLength);
  }

  const created = await client.createRecord<{ id: string; success: boolean; errors?: Array<{ message?: string }> }>(
    "Task",
    values,
  );
  if (!created.success || !created.id) {
    const detail = (created.errors ?? []).map((item) => item.message).filter(Boolean).join("; ");
    throw new Error(detail || "Salesforce did not confirm the Orum call Task.");
  }
  return { taskId: created.id, created: true };
}
