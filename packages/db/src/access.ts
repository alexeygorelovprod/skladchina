import type { Membership, Business, User, Prisma } from "@prisma/client";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import type { Db } from "./mail.js";

export function isPartnerRole(role: string): boolean {
  return role === "founder" || role === "partner";
}

export async function assertMaintenanceOff(): Promise<void> {
  const row = await prisma.serviceSetting.findUnique({ where: { key: "service" } });
  const value = row?.value as { maintenanceMode?: boolean } | null;
  if (value?.maintenanceMode) throw new AppError(503, "MAINTENANCE");
}

export async function activePartners(db: Db, businessId: string) {
  return db.membership.findMany({
    where: { businessId, status: "active", role: { in: ["founder", "partner"] } },
    include: { user: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function loadMember(
  userId: string,
  businessId: string,
  options?: { allowExited?: boolean; write?: boolean },
): Promise<{ user: User; business: Business; membership: Membership }> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status === "deleted") throw new AppError(401, "UNAUTHORIZED");
  if (user.status === "blocked") throw new AppError(403, "USER_BLOCKED");
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(404, "NOT_FOUND");
  const membership = await prisma.membership.findUnique({
    where: { businessId_userId: { businessId, userId } },
  });
  if (!membership) throw new AppError(403, "NOT_A_MEMBER");
  const visible = membership.status === "active" || (options?.allowExited === true && membership.status === "exited");
  if (!visible) throw new AppError(403, "NOT_A_MEMBER");
  if (options?.write) {
    await assertMaintenanceOff();
    if (business.isDemo) throw new AppError(403, "DEMO_READONLY");
    if (business.status === "frozen") throw new AppError(423, "BUSINESS_FROZEN");
    if (business.status === "closed") throw new AppError(423, "BUSINESS_CLOSED");
    if (!isPartnerRole(membership.role) || membership.status !== "active") {
      throw new AppError(403, "OBSERVER_READONLY");
    }
  }
  return { user, business, membership };
}

export async function requireActiveUser(userId: string): Promise<User> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status === "deleted") throw new AppError(401, "UNAUTHORIZED");
  if (user.status === "blocked") throw new AppError(403, "USER_BLOCKED");
  return user;
}

export type ShareLineInput = { membershipId: string; shareBp: number };

export function normalizeShares(raw: ShareLineInput[], partnerIds: string[]): ShareLineInput[] {
  if (raw.length !== partnerIds.length) throw new AppError(400, "SHARE_ROSTER");
  const ids = new Set(raw.map((row) => row.membershipId));
  if (ids.size !== raw.length || partnerIds.some((id) => !ids.has(id))) throw new AppError(400, "SHARE_ROSTER");
  for (const row of raw) {
    if (!Number.isInteger(row.shareBp) || row.shareBp < 0 || row.shareBp > 10_000) {
      throw new AppError(400, "SHARE_SUM");
    }
  }
  if (raw.reduce((sum, row) => sum + row.shareBp, 0) !== 10_000) throw new AppError(400, "SHARE_SUM");
  return raw;
}

export async function supportEmail(db: Db): Promise<string> {
  const row = await db.serviceSetting.findUnique({ where: { key: "service" } });
  const value = row?.value as { supportEmail?: string } | null;
  return value?.supportEmail || "admin@skladchina.local";
}

export type JsonObject = Prisma.JsonObject;
