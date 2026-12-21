import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/auth/session";
import { getSalesforceUserById } from "@/lib/auth/user-store";
import { CampaignDetailsWorkspace } from "@/components/campaign-details-workspace";

export const dynamic = "force-dynamic";

export default async function CampaignDetailsPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const user = await getSalesforceUserById(userId);
  if (!user) redirect("/");
  return <CampaignDetailsWorkspace />;
}
