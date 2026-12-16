import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/auth/session";

export async function requireUser() {
  const userId = await getSessionUserId();
  if (!userId) throw new Error("UNAUTHENTICATED");
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error("UNAUTHENTICATED");
  return user;
}