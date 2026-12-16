import { SalesforceClient, type SfRecord } from "@/lib/salesforce/client";
import { soqlIn } from "@/lib/salesforce/field-map";

type TaskRecord = SfRecord & { WhoId?: string; TaskSubtype?: string; Type?: string; ActivityDate?: string; CreatedDate?: string };
type EmailRecord = SfRecord & { RelatedToId?: string; MessageDate?: string; CreatedDate?: string };
export type ContactEngagement = {
  emailEngaged: boolean; lastEmailAt: string | null;
  callEngaged: boolean; lastCallAt: string | null;
  taskEngaged: boolean; lastTaskAt: string | null;
};
function newest(current: string | null, value?: string) {
  if (!value) return current;
  return !current || new Date(value).getTime() > new Date(current).getTime() ? value : current;
}

export async function calculateEngagement(client: SalesforceClient, contactIds: string[], lookbackDays = 90) {
  const result: Record<string, ContactEngagement> = {};
  for (const id of contactIds) result[id] = {
    emailEngaged: false, lastEmailAt: null, callEngaged: false, lastCallAt: null, taskEngaged: false, lastTaskAt: null,
  };
  if (!contactIds.length) return result;
  const since = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
  const ids = soqlIn(contactIds);
  const [tasks, emails] = await Promise.all([
    client.queryAllPages<TaskRecord>(`SELECT Id, WhoId, TaskSubtype, Type, ActivityDate, CreatedDate FROM Task WHERE WhoId IN ${ids} AND CreatedDate >= ${since} ORDER BY CreatedDate DESC LIMIT 10000`, 10000),
    client.queryAllPages<EmailRecord>(`SELECT Id, RelatedToId, MessageDate, CreatedDate FROM EmailMessage WHERE RelatedToId IN ${ids} AND CreatedDate >= ${since} ORDER BY CreatedDate DESC LIMIT 10000`, 10000),
  ]);
  for (const task of tasks) {
    if (!task.WhoId || !result[task.WhoId]) continue;
    const item = result[task.WhoId], date = task.ActivityDate || task.CreatedDate;
    const subtype = (task.TaskSubtype || "").toLowerCase(), type = (task.Type || "").toLowerCase();
    if (subtype === "call" || type === "call") {
      item.callEngaged = true; item.lastCallAt = newest(item.lastCallAt, date);
    } else if (subtype === "email" || type === "email") {
      item.emailEngaged = true; item.lastEmailAt = newest(item.lastEmailAt, date);
    } else {
      item.taskEngaged = true; item.lastTaskAt = newest(item.lastTaskAt, date);
    }
  }
  for (const email of emails) {
    const id = email.RelatedToId || "";
    if (!id || !result[id]) continue;
    result[id].emailEngaged = true;
    result[id].lastEmailAt = newest(result[id].lastEmailAt, email.MessageDate || email.CreatedDate);
  }
  return result;
}