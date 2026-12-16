import bcrypt from "bcryptjs";
import { TOTP } from "otpauth";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { audit, finish } from "./mail.js";
import { newId } from "./ids.js";

function totpFor(secret: string): TOTP {
  return new TOTP({ secret, algorithm: "SHA1", digits: 6, period: 30 });
}

export async function verifyAdmin(email: string, password: string, token: string, allowlist: string[]) {
  const normalized = email.trim().toLowerCase();
  if (!allowlist.includes(normalized)) throw new AppError(401, "ADMIN_BAD_CREDENTIALS");
  const admin = await prisma.adminUser.findUnique({ where: { email: normalized } });
  if (!admin) throw new AppError(401, "ADMIN_BAD_CREDENTIALS");
  const passwordOk = await bcrypt.compare(password, admin.passwordHash);
  if (!passwordOk || totpFor(admin.totpSecret).validate({ token, window: 1 }) === null) {
    throw new AppError(401, passwordOk ? "ADMIN_BAD_TOTP" : "ADMIN_BAD_CREDENTIALS");
  }
  return { id: admin.id, email: admin.email };
}

export async function assertAdminTotp(adminId: string, token: string): Promise<void> {
  const admin = await prisma.adminUser.findUnique({ where: { id: adminId } });
  if (!admin) throw new AppError(401, "UNAUTHORIZED");
  if (totpFor(admin.totpSecret).validate({ token, window: 1 }) === null) throw new AppError(401, "ADMIN_BAD_TOTP");
}

export async function currentAdminCode(email: string) {
  const admin = await prisma.adminUser.findUnique({ where: { email } });
  if (!admin) return null;
  return { secret: admin.totpSecret, code: totpFor(admin.totpSecret).generate() };
}

async function assertComplaintAccess(businessId: string): Promise<void> {
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(404, "NOT_FOUND");
  const count = await prisma.complaint.count({ where: { businessId } });
  if (count === 0) throw new AppError(403, "FORBIDDEN");
}

export async function adminReadChat(adminId: string, businessId: string) {
  await assertComplaintAccess(businessId);
  const messages = await prisma.chatMessage.findMany({ where: { businessId }, orderBy: { createdAt: "asc" } });
  const users = await prisma.user.findMany({ where: { id: { in: messages.map((message) => message.authorId).filter((id): id is string => Boolean(id)) } } });
  const names = new Map(users.map((user) => [user.id, user.displayName]));
  await audit(prisma, { businessId, actorType: "admin", actorId: adminId, action: "admin.viewed_chat", payload: {} });
  return messages.map((message) => ({
    id: message.id,
    body: message.body,
    authorName: message.authorId ? names.get(message.authorId) || "" : "",
    createdAt: message.createdAt.toISOString(),
  }));
}

export async function adminReadAudit(adminId: string, businessId: string) {
  await assertComplaintAccess(businessId);
  const events = await prisma.auditEvent.findMany({ where: { businessId }, orderBy: { createdAt: "desc" }, take: 200 });
  await audit(prisma, { businessId, actorType: "admin", actorId: adminId, action: "admin.viewed_audit", payload: {} });
  return events.map((event) => ({
    id: event.id,
    action: event.action,
    actorType: event.actorType,
    payload: event.payload,
    createdAt: event.createdAt.toISOString(),
  }));
}

export async function listComplaints() {
  const rows = await prisma.complaint.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { business: true } });
  const userIds = [...new Set(rows.flatMap((row) => [row.authorId, row.targetId]))];
  const users = await prisma.user.findMany({ where: { id: { in: userIds } } });
  const names = new Map(users.map((user) => [user.id, user.displayName || user.email]));
  return rows.map((row) => ({
    id: row.id,
    businessId: row.businessId,
    businessName: row.business.name,
    authorId: row.authorId,
    authorName: names.get(row.authorId) ?? "",
    targetId: row.targetId,
    targetName: names.get(row.targetId) ?? "",
    reason: row.reason,
    status: row.status,
    resolution: row.resolution,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function resolveComplaint(adminId: string, complaintId: string, resolution: string): Promise<void> {
  const complaint = await prisma.complaint.findUnique({ where: { id: complaintId } });
  if (!complaint) throw new AppError(404, "NOT_FOUND");
  if (complaint.status === "resolved") return;
  await prisma.complaint.update({
    where: { id: complaintId },
    data: { status: "resolved", resolution, resolvedBy: adminId, resolvedAt: new Date() },
  });
  await audit(prisma, {
    businessId: complaint.businessId,
    actorType: "admin",
    actorId: adminId,
    action: "complaint.resolved",
    payload: { complaintId, resolution },
  });
}

export async function setBusinessFrozen(adminId: string, businessId: string, frozen: boolean, token: string): Promise<void> {
  await assertAdminTotp(adminId, token);
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business || business.isDemo) throw new AppError(404, "NOT_FOUND");
  if (frozen) {
    if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
    await prisma.business.update({ where: { id: businessId }, data: { status: "frozen", frozenAt: new Date() } });
  } else {
    if (business.status !== "frozen") throw new AppError(409, "NOT_ACTIVE");
    await prisma.business.update({ where: { id: businessId }, data: { status: "active", frozenAt: null } });
  }
  await audit(prisma, {
    businessId,
    actorType: "admin",
    actorId: adminId,
    action: frozen ? "business.frozen" : "business.unfrozen",
    payload: {},
  });
}

export async function setUserBlocked(adminId: string, userId: string, blocked: boolean, token: string): Promise<void> {
  await assertAdminTotp(adminId, token);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status === "deleted") throw new AppError(404, "NOT_FOUND");
  await prisma.user.update({ where: { id: userId }, data: { status: blocked ? "blocked" : "active" } });
  if (blocked) await prisma.refreshToken.deleteMany({ where: { userId } });
  await audit(prisma, {
    actorType: "admin",
    actorId: adminId,
    action: blocked ? "account.blocked" : "account.unblocked",
    payload: { userId },
  });
  finish([], null);
}

export async function listUsers(query: string) {
  const q = query.trim();
  const users = await prisma.user.findMany({
    where: q
      ? { OR: [{ email: { contains: q, mode: "insensitive" } }, { displayName: { contains: q, mode: "insensitive" } }] }
      : undefined,
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return users.map((user) => ({
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
  }));
}

export async function listAdminBusinesses() {
  const businesses = await prisma.business.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  return businesses.map((business) => ({
    id: business.id,
    name: business.name,
    status: business.status,
    currency: business.currency,
    isDemo: business.isDemo,
    createdAt: business.createdAt.toISOString(),
  }));
}

export async function getSettings() {
  const row = await prisma.serviceSetting.findUnique({ where: { key: "service" } });
  const value = (row?.value ?? {}) as { supportEmail?: string; maintenanceMode?: boolean };
  return { supportEmail: value.supportEmail ?? "admin@skladchina.local", maintenanceMode: Boolean(value.maintenanceMode) };
}

export async function updateSettings(adminId: string, input: { supportEmail: string; maintenanceMode: boolean }): Promise<void> {
  await prisma.serviceSetting.upsert({
    where: { key: "service" },
    create: { key: "service", value: input },
    update: { value: input },
  });
  await audit(prisma, { actorType: "admin", actorId: adminId, action: "settings.updated", payload: input });
}
