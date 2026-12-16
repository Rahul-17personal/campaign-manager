import { redirect } from "next/navigation";
import { getSessionUserId } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { CampaignWorkspace } from "@/components/campaign-workspace";

export const dynamic = "force-dynamic";
export default async function DashboardPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/");
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) redirect("/");
  return <CampaignWorkspace username={user.salesforceUsername ?? "Salesforce user"} salesforceUserId={user.salesforceUserId} />;
}