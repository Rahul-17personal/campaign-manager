import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn } from "@/lib/salesforce/field-map";

type TaskRecord = SfRecord & {
  WhoId?: string; TaskSubtype?: string; Type?: string; ActivityDate?: string; CreatedDate?: string;
};
type EmailMessageRecord = SfRecord & {
  Id: string; CreatedDate?: string; MessageDate?: string;
};
type EmailRelationRecord = SfRecord & {
  RelationId?: string; EmailMessageId?: string;
};
export type ContactEngagement = {
  emailEngaged: boolean; lastEmailAt: string | null;
  callEngaged: boolean; lastCallAt: string | null;
  taskEngaged: boolean; lastTaskAt: string | null;
};

function newest(current: string | null, candidate?: string) {
  if (!candidate) return current;
  return !current || new Date(candidate).getTime() > new Date(current).getTime() ? candidate : current;
}

export async function calculateEngagement(client: SalesforceClient, contactIds: string[], lookbackDays = 90) {
  const result: Record<string, ContactEngagement> = {};
  for (const id of contactIds) result[id] = {
    emailEngaged: false, lastEmailAt: null, callEngaged: false, lastCallAt: null, taskEngaged: false, lastTaskAt: null,
  };
  if (!contactIds.length) return result;

  const since = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
  const ids = soqlIn(contactIds);
  const [tasks, emailMessages] = await Promise.all([
    client.queryAllPages<TaskRecord>(
      `SELECT Id, WhoId, TaskSubtype, Type, ActivityDate, CreatedDate FROM Task WHERE WhoId IN ${ids} AND CreatedDate >= ${since} ORDER BY CreatedDate DESC LIMIT 10000`, 10000),
    client.queryAllPages<EmailMessageRecord>(
      `SELECT Id, CreatedDate, MessageDate FROM EmailMessage WHERE Id IN (SELECT EmailMessageId FROM EmailMessageRelation WHERE RelationId IN ${ids}) AND CreatedDate >= ${since} ORDER BY CreatedDate DESC LIMIT 10000`, 10000),
  ]);

  for (const task of tasks) {
    if (!task.WhoId || !result[task.WhoId]) continue;
    const item = result[task.WhoId], date = task.ActivityDate || task.CreatedDate;
    const subtype = (task.TaskSubtype || "").toLowerCase();
    const type = (task.Type || "").toLowerCase();
    if (subtype === "call" || type === "call") {
      item.callEngaged = true;
      item.lastCallAt = newest(item.lastCallAt, date);
    } else if (subtype === "email" || type === "email") {
      item.emailEngaged = true;
      item.lastEmailAt = newest(item.lastEmailAt, date);
    } else {
      item.taskEngaged = true;
      item.lastTaskAt = newest(item.lastTaskAt, date);
    }
  }

  // EmailMessageRelation is the activity relation model that connects an individual
  // EmailMessage to Contact/Lead participants (RelationId). The semi-join above is
  // supported by Salesforce's activity relation model in orgs where enhanced email is enabled.
  // We fetch relations separately to associate messages with each selected Contact.
  const relations = await client.queryAllPages<EmailRelationRecord>(
    `SELECT EmailMessageId, RelationId FROM EmailMessageRelation WHERE RelationId IN ${ids} LIMIT 10000`, 10000);
  const messageById = new Map(emailMessages.map((message) => [message.Id, message]));
  for (const relation of relations) {
    const contactId = relation.RelationId || "";
    const messageId = relation.EmailMessageId || "";
    const message = messageById.get(messageId);
    if (!contactId || !message || !result[contactId]) continue;
    const item = result[contactId];
    item.emailEngaged = true;
    item.lastEmailAt = newest(item.lastEmailAt, message.MessageDate || message.CreatedDate);
  }
  return result;
}