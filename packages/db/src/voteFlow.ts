import type { Prisma, Vote } from "@prisma/client";
import {
  evaluateVote,
  exitValueMinor,
  sharesByContribution,
  thresholdBp,
  voteKind,
  type BallotChoice,
  type VoteSubject,
} from "@skladchina/domain";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { activePartners, loadMember, normalizeShares, type ShareLineInput } from "./access.js";
import { audit, finish, notify, tr, type OutboundEmail } from "./mail.js";
import { makeCode, newId } from "./ids.js";
import { insertShareTable } from "./shares.js";
import { computeNetAssets } from "./periodFlow.js";

type Tx = Prisma.TransactionClient;

function asObject(value: Prisma.JsonValue): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function asShares(value: unknown): ShareLineInput[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const row = item as { membershipId?: string; shareBp?: number };
    return { membershipId: String(row.membershipId), shareBp: Number(row.shareBp) };
  });
}

export async function createExpenseVote(
  tx: Tx,
  input: { businessId: string; createdBy: string; entryId: string; amountMinor: bigint; category: string },
): Promise<{ voteId: string; emails: OutboundEmail[] }> {
  const voteId = newId();
  await tx.vote.create({
    data: {
      id: voteId,
      businessId: input.businessId,
      kind: "ordinary",
      subject: "expense",
      thresholdBp: 5000,
      title: "Расход выше лимита",
      payload: {
        ledgerEntryId: input.entryId,
        amountMinor: input.amountMinor.toString(),
        category: input.category,
      },
      createdBy: input.createdBy,
    },
  });
  const partners = await activePartners(tx, input.businessId);
  const emails = await notify(
    tx,
    partners.map((partner) => partner.userId).filter((id) => id !== input.createdBy),
    "spend_approval",
    (person) => ({
      title: tr(person.locale, "Расход ждёт одобрения", "Expense is waiting for approval"),
      body: tr(person.locale, `Категория: ${input.category}`, `Category: ${input.category}`),
    }),
    { voteId, businessId: input.businessId },
  );
  await audit(tx, {
    businessId: input.businessId,
    actorType: "user",
    actorId: input.createdBy,
    action: "vote.opened",
    payload: { voteId, subject: "expense" },
  });
  return { voteId, emails };
}

async function openInvite(tx: Tx, vote: Vote, role: "partner" | "observer", email: string): Promise<OutboundEmail[]> {
  const code = makeCode();
  const business = await tx.business.findUnique({ where: { id: vote.businessId } });
  await tx.invitation.create({
    data: {
      id: newId(),
      businessId: vote.businessId,
      code,
      email,
      role,
      createdBy: vote.createdBy,
      expiresAt: new Date(Date.now() + 14 * 24 * 3600 * 1000),
    },
  });
  await audit(tx, {
    businessId: vote.businessId,
    actorType: "system",
    action: "member.invited",
    payload: { code, email, role, voteId: vote.id },
  });
  const invited = await tx.user.findUnique({ where: { email } });
  const partners = await activePartners(tx, vote.businessId);
  const recipients = partners.map((partner) => partner.userId);
  if (invited && invited.status === "active") recipients.push(invited.id);
  return notify(tx, recipients, "invite", (person) => ({
    title: tr(person.locale, `Приглашение в «${business?.name ?? "дело"}»`, `Invitation to “${business?.name ?? "business"}”`),
    body: tr(person.locale, `Код приглашения: ${code}`, `Invitation code: ${code}`),
  }), { code, businessId: vote.businessId });
}

async function applyShares(tx: Tx, businessId: string, shares: ShareLineInput[]): Promise<void> {
  for (const line of shares) {
    await tx.membership.update({ where: { id: line.membershipId }, data: { shareBp: line.shareBp } });
  }
  await insertShareTable(tx, businessId, shares);
}

async function applyApproved(tx: Tx, vote: Vote): Promise<OutboundEmail[]> {
  const payload = asObject(vote.payload);
  if (vote.subject === "share_change" || vote.subject === "work_contribution") {
    const shares = asShares(payload.shares);
    if (vote.subject === "work_contribution") {
      await tx.contribution.create({
        data: {
          id: newId(),
          businessId: vote.businessId,
          membershipId: String(payload.membershipId),
          kind: "work",
          amountMinor: BigInt(String(payload.amountMinor)),
          description: String(payload.description ?? "Работа по задаче"),
          confirmedAt: new Date(),
          taskId: String(payload.taskId),
        },
      });
    }
    await applyShares(tx, vote.businessId, shares);
    return [];
  }
  if (vote.subject === "admit_partner") return openInvite(tx, vote, "partner", String(payload.email));
  if (vote.subject === "observer_appoint") return openInvite(tx, vote, "observer", String(payload.email));
  if (vote.subject === "exclude_partner") {
    const membershipId = String(payload.membershipId);
    const current = await tx.membership.findUnique({ where: { id: membershipId } });
    if (!current || current.status !== "active") return [];
    const amountMinor = BigInt(String(payload.exitValueMinor));
    if (amountMinor !== 0n) {
      await tx.exitSettlement.create({
        data: {
          id: newId(),
          businessId: vote.businessId,
          membershipId,
          amountMinor,
          voteId: vote.id,
          status: "obligated",
        },
      });
    }
    await tx.membership.update({
      where: { id: membershipId },
      data: { status: "exited", exitedAt: new Date(), shareBp: 0 },
    });
    const shares = asShares(payload.shares);
    await applyShares(tx, vote.businessId, shares);
    if (current.role === "founder" && shares.length > 0) {
      const next = [...shares].sort((a, b) => b.shareBp - a.shareBp || a.membershipId.localeCompare(b.membershipId))[0];
      const nextMember = await tx.membership.findUnique({ where: { id: next.membershipId } });
      if (nextMember) {
        await tx.membership.update({ where: { id: next.membershipId }, data: { role: "founder" } });
        await tx.business.update({
          where: { id: vote.businessId },
          data: { founderUserId: nextMember.userId, pendingFounderMembershipId: null },
        });
      }
    }
    return [];
  }
  if (vote.subject === "close_business") {
    await tx.business.update({ where: { id: vote.businessId }, data: { status: "closed", closedAt: new Date() } });
    return [];
  }
  if (vote.subject === "reserve_rate") {
    await tx.business.update({
      where: { id: vote.businessId },
      data: { reserveRateBp: Number(payload.reserveRateBp) },
    });
    return [];
  }
  if (vote.subject === "spend_limit") {
    await tx.business.update({
      where: { id: vote.businessId },
      data: { spendLimitMinor: BigInt(String(payload.spendLimitMinor)) },
    });
    return [];
  }
  return [];
}

async function closeVoteLocked(tx: Tx, voteId: string): Promise<OutboundEmail[]> {
  const vote = await tx.vote.findUnique({ where: { id: voteId }, include: { decision: true, ballots: true } });
  if (!vote || vote.decision) return [];
  const partners = await activePartners(tx, vote.businessId);
  const eligible = partners.filter((partner) => partner.shareBp > 0);
  const answered = new Set(vote.ballots.map((ballot) => ballot.membershipId));
  const pendingShareBp = eligible.filter((partner) => !answered.has(partner.id)).reduce((sum, partner) => sum + partner.shareBp, 0);
  const result = evaluateVote({
    ballots: vote.ballots.map((ballot) => ({ choice: ballot.choice as BallotChoice, shareBp: ballot.shareBp })),
    pendingShareBp,
    thresholdBp: vote.thresholdBp,
  });
  if (result.status === "open") return [];
  await tx.voteDecision.create({
    data: {
      id: newId(),
      voteId,
      result: result.status,
      yesBp: result.yesBp,
      noBp: result.noBp,
      quorumBp: result.quorumBp,
    },
  });
  const emails = result.status === "approved" ? await applyApproved(tx, vote) : [];
  await audit(tx, {
    businessId: vote.businessId,
    actorType: "system",
    action: result.status === "approved" ? "vote.approved" : "vote.rejected",
    payload: { voteId, yesBp: result.yesBp, noBp: result.noBp, quorumBp: result.quorumBp },
  });
  return emails;
}

const USER_SUBJECTS: VoteSubject[] = [
  "task_rules",
  "period_rules",
  "reserve_rate",
  "spend_limit",
  "observer_appoint",
  "work_contribution",
  "share_change",
  "admit_partner",
  "exclude_partner",
  "close_business",
];

export async function createVote(
  userId: string,
  businessId: string,
  input: { subject: VoteSubject; text?: string; reserveRateBp?: number; spendLimitMinor?: bigint; email?: string; membershipId?: string; taskId?: string; shares?: ShareLineInput[] },
): Promise<string> {
  if (!USER_SUBJECTS.includes(input.subject)) throw new AppError(400, "VALIDATION");
  const { business } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  const partners = await activePartners(prisma, businessId);
  const partnerIds = partners.map((partner) => partner.id);
  let payload: Prisma.InputJsonObject = {};
  if (input.subject === "task_rules" || input.subject === "period_rules" || input.subject === "close_business") {
    const text = input.text?.trim() ?? "";
    if (input.subject !== "close_business" && text.length < 1) throw new AppError(400, "VALIDATION");
    payload = { text };
  } else if (input.subject === "reserve_rate") {
    if (input.reserveRateBp === undefined || !Number.isInteger(input.reserveRateBp) || input.reserveRateBp < 0 || input.reserveRateBp > 10_000) {
      throw new AppError(400, "VALIDATION");
    }
    payload = { reserveRateBp: input.reserveRateBp };
  } else if (input.subject === "spend_limit") {
    if (input.spendLimitMinor === undefined || input.spendLimitMinor < 0n) throw new AppError(400, "BAD_MONEY");
    payload = { spendLimitMinor: input.spendLimitMinor.toString() };
  } else if (input.subject === "admit_partner" || input.subject === "observer_appoint") {
    const email = input.email?.trim().toLowerCase() ?? "";
    if (!email.includes("@")) throw new AppError(400, "VALIDATION");
    const existingUser = await prisma.user.findUnique({ where: { email }, include: { memberships: true } });
    if (existingUser?.memberships.some((item) => item.businessId === businessId && item.status === "active")) {
      throw new AppError(409, "ALREADY_MEMBER");
    }
    payload = { email };
  } else if (input.subject === "share_change") {
    payload = { shares: normalizeShares(input.shares ?? [], partnerIds) };
  } else if (input.subject === "exclude_partner") {
    if (partners.length < 2) throw new AppError(409, "LAST_PARTNER");
    const target = partners.find((partner) => partner.id === input.membershipId);
    if (!target) throw new AppError(400, "TARGET_INVALID");
    const net = await computeNetAssets(businessId);
    const remaining = partners.filter((partner) => partner.id !== target.id);
    const weighted = remaining.map((partner) => ({ id: partner.id, amountMinor: BigInt(partner.shareBp) }));
    const basis = weighted.every((item) => item.amountMinor === 0n)
      ? weighted.map((item) => ({ ...item, amountMinor: 1n }))
      : weighted;
    payload = {
      membershipId: target.id,
      exitValueMinor: exitValueMinor(net, target.shareBp).toString(),
      netAssetsMinor: net.toString(),
      shares: sharesByContribution(basis).map((share) => ({ membershipId: share.id, shareBp: share.shareBp })),
    };
  } else if (input.subject === "work_contribution") {
    const task = await prisma.task.findFirst({ where: { id: input.taskId ?? "", businessId } });
    if (!task || task.status !== "done" || !task.costMinor || task.costMinor <= 0n) throw new AppError(409, "TASK_STATE");
    const assignee = partners.find((partner) => partner.id === task.assigneeId);
    if (!assignee) throw new AppError(400, "TARGET_INVALID");
    const existingVotes = await prisma.vote.findMany({ where: { businessId, subject: "work_contribution" } });
    if (existingVotes.some((vote) => asObject(vote.payload).taskId === task.id)) throw new AppError(409, "ALREADY_PROPOSED");
    const taken = await prisma.contribution.findUnique({ where: { taskId: task.id } });
    if (taken) throw new AppError(409, "ALREADY_PROPOSED");
    let shares: ShareLineInput[];
    if (business.shareMode === "by_contribution") {
      const confirmed = await prisma.contribution.findMany({ where: { businessId, confirmedAt: { not: null } } });
      const items = partners.map((partner) => ({
        id: partner.id,
        amountMinor:
          confirmed.filter((item) => item.membershipId === partner.id).reduce((sum, item) => sum + item.amountMinor, 0n) +
          (partner.id === assignee.id ? task.costMinor ?? 0n : 0n),
      }));
      shares = sharesByContribution(items).map((share) => ({ membershipId: share.id, shareBp: share.shareBp }));
    } else {
      shares = normalizeShares(input.shares ?? [], partnerIds);
    }
    payload = {
      taskId: task.id,
      membershipId: assignee.id,
      amountMinor: task.costMinor.toString(),
      description: task.title,
      shares,
    };
  }
  const voteId = newId();
  const subject = input.subject;
  const emails = await prisma.$transaction(async (tx) => {
    await tx.vote.create({
      data: {
        id: voteId,
        businessId,
        kind: voteKind(subject),
        subject,
        thresholdBp: thresholdBp(subject),
        title: subject,
        payload,
        createdBy: userId,
      },
    });
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "vote.opened", payload: { voteId, subject } });
    return notify(
      tx,
      partners.map((partner) => partner.userId).filter((id) => id !== userId),
      "new_vote",
      (person) => ({
        title: tr(person.locale, "Новое голосование", "New vote"),
        body: tr(person.locale, `Тема: ${subject}`, `Subject: ${subject}`),
      }),
      { voteId, businessId, subject },
    );
  });
  return finish(emails, voteId);
}

export async function castBallot(userId: string, voteId: string, choice: BallotChoice): Promise<void> {
  const vote = await prisma.vote.findUnique({ where: { id: voteId }, include: { decision: true } });
  if (!vote) throw new AppError(404, "NOT_FOUND");
  if (vote.decision) throw new AppError(409, "VOTE_CLOSED");
  const { business, membership } = await loadMember(userId, vote.businessId, { write: true });
  if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  if (membership.shareBp <= 0) throw new AppError(403, "ZERO_SHARE");
  const emails = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${voteId}))`;
    const fresh = await tx.voteDecision.findUnique({ where: { voteId } });
    if (fresh) throw new AppError(409, "VOTE_CLOSED");
    const existing = await tx.ballot.findUnique({ where: { voteId_membershipId: { voteId, membershipId: membership.id } } });
    if (existing) throw new AppError(409, "VOTE_FINAL");
    await tx.ballot.create({
      data: { id: newId(), voteId, membershipId: membership.id, choice, shareBp: membership.shareBp },
    });
    await audit(tx, {
      businessId: vote.businessId,
      actorType: "user",
      actorId: userId,
      action: "vote.cast",
      payload: { voteId, choice },
    });
    return closeVoteLocked(tx, voteId);
  });
  finish(emails, null);
}
