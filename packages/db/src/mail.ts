import type { Prisma } from "@prisma/client";
import { prisma } from "./client.js";
import { newId, tr } from "./ids.js";

export type OutboundEmail = { to: string; subject: string; body: string };
export type Db = Prisma.TransactionClient | typeof prisma;

export async function audit(
  db: Db,
  event: {
    businessId?: string | null;
    actorType: string;
    actorId?: string | null;
    action: string;
    payload?: Prisma.InputJsonValue;
  },
): Promise<void> {
  await db.auditEvent.create({
    data: {
      id: newId(),
      businessId: event.businessId ?? null,
      actorType: event.actorType,
      actorId: event.actorId ?? null,
      action: event.action,
      payload: event.payload ?? {},
    },
  });
}

export async function notify(
  db: Db,
  userIds: string[],
  type: string,
  text: (user: { locale: string }) => { title: string; body: string },
  payload: Prisma.InputJsonValue = {},
): Promise<OutboundEmail[]> {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return [];
  const users = await db.user.findMany({ where: { id: { in: unique }, status: "active" } });
  const emails: OutboundEmail[] = [];
  for (const user of users) {
    const message = text(user);
    await db.notification.create({
      data: {
        id: newId(),
        userId: user.id,
        type,
        title: message.title,
        body: message.body,
        payload,
      },
    });
    await db.emailOutbox.create({
      data: { id: newId(), toEmail: user.email, subject: message.title, body: message.body },
    });
    emails.push({ to: user.email, subject: message.title, body: message.body });
  }
  return emails;
}

export async function queueEmail(db: Db, to: string, subject: string, body: string): Promise<OutboundEmail> {
  await db.emailOutbox.create({ data: { id: newId(), toEmail: to, subject, body } });
  return { to, subject, body };
}

export function logEmails(emails: OutboundEmail[]): void {
  for (const email of emails) {
    console.log(`[skladchina][email] to=${email.to} subject=${email.subject}\n${email.body}`);
  }
}

export function finish<T>(emails: OutboundEmail[], value: T): T {
  logEmails(emails);
  return value;
}

export { tr };
