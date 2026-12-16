import { randomInt } from "node:crypto";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { hashValue, newId, sameHash } from "./ids.js";
import { assertMaintenanceOff, requireActiveUser } from "./access.js";
import { audit, finish } from "./mail.js";

const DEMO_SUFFIX = "@demo.skladchina.local";

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function requestEmailCode(input: {
  email: string;
  pepper: string;
  allow: () => Promise<boolean>;
  expose: boolean;
}): Promise<{ devCode?: string }> {
  const email = normalizeEmail(input.email);
  if (!email.includes("@") || email.length > 160) throw new AppError(400, "VALIDATION");
  if (email.endsWith(DEMO_SUFFIX)) throw new AppError(400, "DEMO_EMAIL");
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing?.status === "blocked") throw new AppError(403, "USER_BLOCKED");
  if (!(await input.allow())) throw new AppError(429, "RATE_LIMITED");
  const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  await prisma.emailCode.deleteMany({ where: { email } });
  await prisma.emailCode.create({
    data: { id: newId(), email, codeHash: hashValue(code, input.pepper), expiresAt },
  });
  console.log(`[skladchina][email-code] email=${email} code=${code}`);
  return input.expose ? { devCode: code } : {};
}

export async function verifyEmailCode(input: {
  email: string;
  code: string;
  displayName?: string;
  pepper: string;
}): Promise<{ id: string; email: string; displayName: string; locale: string }> {
  const email = normalizeEmail(input.email);
  const record = await prisma.emailCode.findFirst({ where: { email }, orderBy: { createdAt: "desc" } });
  if (!record) throw new AppError(401, "BAD_CODE");
  if (record.expiresAt.getTime() < Date.now()) throw new AppError(401, "CODE_EXPIRED");
  if (!sameHash(record.codeHash, hashValue(input.code.trim(), input.pepper))) throw new AppError(401, "BAD_CODE");
  const user = await prisma.$transaction(async (tx) => {
    const found = await tx.user.findUnique({ where: { email } });
    if (found?.status === "blocked") throw new AppError(403, "USER_BLOCKED");
    if (found?.status === "deleted") throw new AppError(403, "USER_BLOCKED");
    if (found) return found;
    const displayName = input.displayName?.trim() ?? "";
    if (displayName.length < 1 || displayName.length > 80) throw new AppError(400, "NAME_REQUIRED");
    return tx.user.create({
      data: {
        id: newId(),
        email,
        displayName,
        providers: { create: { id: newId(), provider: "email", providerUserId: email } },
      },
    });
  });
  await prisma.emailCode.deleteMany({ where: { email } });
  return { id: user.id, email: user.email, displayName: user.displayName, locale: user.locale };
}

export async function updateProfile(
  userId: string,
  patch: { displayName?: string; phone?: string | null; locale?: string },
) {
  const user = await requireActiveUser(userId);
  const data: { displayName?: string; phone?: string | null; locale?: string } = {};
  if (patch.displayName !== undefined) {
    const displayName = patch.displayName.trim();
    if (displayName.length < 1 || displayName.length > 80) throw new AppError(400, "VALIDATION");
    data.displayName = displayName;
  }
  if (patch.phone !== undefined) {
    if (patch.phone === null || patch.phone.trim() === "") data.phone = null;
    else if (!/^\+?[0-9]{8,16}$/.test(patch.phone.trim())) throw new AppError(400, "VALIDATION");
    else data.phone = patch.phone.trim();
  }
  if (patch.locale !== undefined) {
    if (patch.locale !== "ru" && patch.locale !== "en") throw new AppError(400, "VALIDATION");
    data.locale = patch.locale;
  }
  const updated = await prisma.user.update({ where: { id: user.id }, data });
  return { id: updated.id, email: updated.email, displayName: updated.displayName, phone: updated.phone, locale: updated.locale };
}

export async function deleteAccount(userId: string): Promise<void> {
  await assertMaintenanceOff();
  await requireActiveUser(userId);
  const emails = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: {
        email: `deleted-${userId}@deleted.local`,
        displayName: "",
        phone: null,
        status: "deleted",
        deletedAt: new Date(),
      },
    });
    await tx.authProvider.deleteMany({ where: { userId } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await audit(tx, { actorType: "user", actorId: userId, action: "account.deleted", payload: {} });
    return [];
  });
  finish(emails, null);
}

export async function publicSettings() {
  const row = await prisma.serviceSetting.findUnique({ where: { key: "service" } });
  const value = (row?.value ?? {}) as { supportEmail?: string; maintenanceMode?: boolean };
  return {
    supportEmail: value.supportEmail ?? "admin@skladchina.local",
    maintenanceMode: Boolean(value.maintenanceMode),
  };
}
