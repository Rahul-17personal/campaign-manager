import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn } from "@/lib/salesforce/field-map";

type TaskRecord = SfRecord & {
  WhoId?: string; TaskSubtype?: string; ActivityDate?: string; CreatedDate?: string;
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
  for (const id of contactIds) {
    result[id] = {
      emailEngaged: false, lastEmailAt: null, callEngaged: false, lastCallAt: null,
      taskEngaged: false, lastTaskAt: null,
    };
  }
  if (!contactIds.length) return result;

  const since = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
  const ids = soqlIn(contactIds);

  // Activity relations identify which Contact participated in each enhanced EmailMessage.
  const [tasks, relations] = await Promise.all([
    client.queryAllPages<TaskRecord>(
      `SELECT Id, WhoId, TaskSubtype, ActivityDate, CreatedDate
       FROM Task WHERE WhoId IN ${ids} AND CreatedDate >= ${since}
       ORDER BY CreatedDate DESC LIMIT 10000`, 10000),
    client.queryAllPages<EmailRelationRecord>(
      `SELECT Id, EmailMessageId, RelationId FROM EmailMessageRelation
       WHERE RelationId IN ${ids}
         AND EmailMessageId IN (
           SELECT Id FROM EmailMessage
           WHERE MessageDate >= ${since}
              OR (MessageDate = NULL AND CreatedDate >= ${since})
         )
       LIMIT 10000`, 10000),
  ]);

  for (const task of tasks) {
    if (!task.WhoId || !result[task.WhoId]) continue;
    const item = result[task.WhoId];
    const date = task.ActivityDate || task.CreatedDate;
    const subtype = (task.TaskSubtype || "").toLowerCase();

    // TaskSubtype is the Salesforce activity classification field. Avoid Task.Type:
    // it is not exposed in every org and is not needed for Call/Email classification.
    if (subtype === "call") {
      item.callEngaged = true;
      item.lastCallAt = newest(item.lastCallAt, date);
    } else if (subtype === "email") {
      item.emailEngaged = true;
      item.lastEmailAt = newest(item.lastEmailAt, date);
    } else {
      item.taskEngaged = true;
      item.lastTaskAt = newest(item.lastTaskAt, date);
    }
  }

  const messageIds = [...new Set(relations.map((relation) => relation.EmailMessageId).filter((id): id is string => Boolean(id)))];
  if (messageIds.length) {
    const messages = await client.queryAllPages<EmailMessageRecord>(
      `SELECT Id, MessageDate, CreatedDate FROM EmailMessage
       WHERE Id IN ${soqlIn(messageIds)}
       ORDER BY MessageDate DESC LIMIT 10000`, 10000);
    const messageById = new Map(messages.map((message) => [message.Id, message]));

    for (const relation of relations) {
      const contactId = relation.RelationId || "";
      const messageId = relation.EmailMessageId || "";
      const message = messageById.get(messageId);
      if (!contactId || !message || !result[contactId]) continue;
      const item = result[contactId];
      item.emailEngaged = true;
      item.lastEmailAt = newest(item.lastEmailAt, message.MessageDate || message.CreatedDate);
    }
  }

  return result;
}
