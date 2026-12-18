import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/auth/session";
import { getSalesforceUserById } from "@/lib/auth/user-store";
import { SavedCampaignsWorkspace } from "@/components/saved-campaigns-workspace";

export const dynamic = "force-dynamic";

export default async function CallingCampaignsPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const user = await getSalesforceUserById(userId);
  if (!user) redirect("/");
  return <SavedCampaignsWorkspace username={user.salesforceUsername ?? "Salesforce user"} channel="CALL" />;
}
