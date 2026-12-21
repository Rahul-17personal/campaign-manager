import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/auth/session";
import { getSalesforceUserById } from "@/lib/auth/user-store";
import { ReportsWorkspace } from "@/components/reports-workspace";

export const dynamic = "force-dynamic";

export default async function ReportsPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const user = await getSalesforceUserById(userId);
  if (!user) redirect("/");
  return <ReportsWorkspace username={user.salesforceUsername ?? "Salesforce user"} />;
}
