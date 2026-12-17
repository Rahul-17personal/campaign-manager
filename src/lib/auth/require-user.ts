import { getSessionUserId } from "@/lib/auth/session";
import { getSalesforceUserById } from "@/lib/auth/user-store";

export async function requireUser() {
  const userId = await getSessionUserId();
  if (!userId) throw new Error("UNAUTHENTICATED");
  const user = await getSalesforceUserById(userId);
  if (!user) throw new Error("UNAUTHENTICATED");
  return user;
}