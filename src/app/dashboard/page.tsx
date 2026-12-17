import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/auth/session";
import { getSalesforceUserById } from "@/lib/auth/user-store";
import { CampaignWorkspace } from "@/components/campaign-workspace";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const user = await getSalesforceUserById(userId);
  if (!user) redirect("/");
  return <CampaignWorkspace username={user.salesforceUsername ?? "Salesforce user"} salesforceUserId={user.salesforceUserId} />;
}