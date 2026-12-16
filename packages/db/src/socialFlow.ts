import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { isPartnerRole, loadMember, requireActiveUser, supportEmail } from "./access.js";
import { audit, finish, queueEmail, tr } from "./mail.js";
import { newId } from "./ids.js";
import { createVote } from "./voteFlow.js";
import type { ShareLineInput } from "./access.js";

export async function createTask(
  userId: string,
  businessId: string,
  input: { title: string; description: string; assigneeId: string; dueOn?: string | null; costMinor?: bigint | null },
): Promise<string> {
  const { business } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  const assignee = await prisma.membership.findFirst({
    where: { id: input.assigneeId, businessId, status: "active" },
  });
  if (!assignee) throw new AppError(400, "TARGET_INVALID");
  const taskId = newId();
  await prisma.$transaction(async (tx) => {
    await tx.task.create({
      data: {
        id: taskId,
        businessId,
        title: input.title,
        description: input.description,
        assigneeId: assignee.id,
        dueOn: input.dueOn ? new Date(`${input.dueOn}T00:00:00.000Z`) : null,
        costMinor: input.costMinor ?? null,
        createdBy: userId,
        status: "new",
      },
    });
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "task.created", payload: { taskId } });
  });
  return taskId;
}

const transitions: Record<string, string[]> = {
  new: ["in_progress", "cancelled"],
  in_progress: ["done", "cancelled"],
};

export async function updateTaskStatus(userId: string, taskId: string, status: string): Promise<void> {
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) throw new AppError(404, "NOT_FOUND");
  const { membership } = await loadMember(userId, task.businessId, { write: true });
  if (membership.userId !== task.createdBy && membership.id !== task.assigneeId) throw new AppError(403, "FORBIDDEN");
  const allowed = transitions[task.status] ?? [];
  if (!allowed.includes(status)) throw new AppError(409, "TASK_STATE");
  await prisma.task.update({ where: { id: taskId }, data: { status } });
  await prisma.$transaction((tx) =>
    audit(tx, { businessId: task.businessId, actorType: "user", actorId: userId, action: "task.updated", payload: { taskId, status } }),
  );
}

export async function proposeTaskContribution(userId: string, taskId: string, shares?: ShareLineInput[]): Promise<string> {
  const task = await prisma.task.findUnique({ where: { id: taskId } });
  if (!task) throw new AppError(404, "NOT_FOUND");
  await loadMember(userId, task.businessId, { write: true });
  return createVote(userId, task.businessId, { subject: "work_contribution", taskId, shares });
}

export async function postMessage(userId: string, businessId: string, body: string): Promise<string> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (!isPartnerRole(membership.role)) throw new AppError(403, "CHAT_HIDDEN");
  if (business.status === "frozen" || business.status === "closed") throw new AppError(423, "BUSINESS_FROZEN");
  const messageId = newId();
  await prisma.chatMessage.create({
    data: { id: messageId, businessId, authorId: userId, body },
  });
  return messageId;
}

export async function fileComplaint(
  userId: string,
  businessId: string,
  input: { targetId: string; reason: string },
): Promise<string> {
  const { membership } = await loadMember(userId, businessId, { allowExited: false });
  if (membership.status !== "active") throw new AppError(403, "NOT_A_MEMBER");
  if (input.targetId === userId) throw new AppError(400, "COMPLAINT_SELF");
  const target = await prisma.membership.findFirst({ where: { businessId, userId: input.targetId } });
  if (!target) throw new AppError(400, "TARGET_INVALID");
  const complaintId = newId();
  const emails = await prisma.$transaction(async (tx) => {
    await tx.complaint.create({
      data: {
        id: complaintId,
        businessId,
        authorId: userId,
        targetId: input.targetId,
        reason: input.reason,
      },
    });
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "complaint.filed", payload: { complaintId } });
    const adminAddress = await supportEmail(tx);
    return [
      await queueEmail(
        tx,
        adminAddress,
        tr("ru", "Новая жалоба", "New complaint"),
        tr("ru", `Жалоба ${complaintId} в бизнесе ${businessId}`, `Complaint ${complaintId} in business ${businessId}`),
      ),
    ];
  });
  return finish(emails, complaintId);
}

export async function recordFile(
  userId: string,
  businessId: string,
  file: { storageKey: string; sha256: string; mime: string; size: number; name: string },
): Promise<string> {
  const { business } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "draft" && business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  const fileId = newId();
  await prisma.$transaction(async (tx) => {
    await tx.storedFile.create({
      data: { id: fileId, businessId, uploaderId: userId, ...file },
    });
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "file.added", payload: { fileId, name: file.name } });
  });
  return fileId;
}

export async function getStoredFile(userId: string, fileId: string) {
  const file = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!file) throw new AppError(404, "NOT_FOUND");
  await loadMember(userId, file.businessId, { allowExited: true });
  return file;
}

export async function listNotifications(userId: string) {
  await requireActiveUser(userId);
  const rows = await prisma.notification.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    payload: row.payload,
    readAt: row.readAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function markNotificationRead(userId: string, notificationId: string): Promise<void> {
  await prisma.notification.updateMany({ where: { id: notificationId, userId }, data: { readAt: new Date() } });
}

export async function markAllNotificationsRead(userId: string): Promise<void> {
  await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
}
