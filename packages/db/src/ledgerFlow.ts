import { DomainError, SUBJECTS, parseIsoDate } from "@skladchina/domain";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { activePartners, loadMember } from "./access.js";
import { audit, finish, notify, tr } from "./mail.js";
import { newId } from "./ids.js";

export type LedgerRow = {
  voteId: string | null;
  vote?: { decision: { result: string } | null } | null;
};

export function ledgerStatus(entry: LedgerRow): "posted" | "pending_vote" | "rejected" {
  if (!entry.voteId) return "posted";
  if (!entry.vote?.decision) return "pending_vote";
  return entry.vote.decision.result === "approved" ? "posted" : "rejected";
}

async function postedEntry(businessId: string, entryId: string) {
  const entry = await prisma.ledgerEntry.findFirst({
    where: { id: entryId, businessId },
    include: { vote: { include: { decision: true } } },
  });
  if (!entry) throw new AppError(404, "NOT_FOUND");
  return entry;
}

export async function listLedger(userId: string, businessId: string) {
  await loadMember(userId, businessId);
  return prisma.ledgerEntry.findMany({
    where: { businessId },
    include: { vote: { include: { decision: true } } },
    orderBy: { createdAt: "desc" },
  });
}

export async function addLedgerEntry(
  userId: string,
  businessId: string,
  input: {
    type: "income" | "expense";
    amountMinor: bigint;
    occurredOn: string;
    category: string;
    comment: string;
    correctsEntryId?: string | null;
    correctionReason?: string | null;
    clientMutationId?: string | null;
    receiptFileId?: string | null;
  },
): Promise<string> {
  const { business, user } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  if (input.amountMinor <= 0n) throw new AppError(400, "BAD_MONEY");
  if (input.category.trim().length < 1) throw new AppError(400, "VALIDATION");
  let occurredOn: Date;
  try {
    occurredOn = parseIsoDate(input.occurredOn);
  } catch (error) {
    if (error instanceof DomainError) throw new AppError(400, error.code);
    throw error;
  }
  if (input.clientMutationId) {
    const existing = await prisma.ledgerEntry.findUnique({ where: { clientMutationId: input.clientMutationId } });
    if (existing) {
      if (existing.businessId !== businessId) throw new AppError(409, "MUTATION_CONFLICT");
      return existing.id;
    }
  }
  if (input.correctsEntryId) {
    await postedEntry(businessId, input.correctsEntryId);
    if (!input.correctionReason || input.correctionReason.trim().length < 3) throw new AppError(400, "CORRECTION_REASON");
  }
  if (input.receiptFileId) {
    const file = await prisma.storedFile.findFirst({ where: { id: input.receiptFileId, businessId } });
    if (!file) throw new AppError(400, "FILE_NOT_FOUND");
  }
  const needsVote = input.type === "expense" && input.amountMinor > business.spendLimitMinor;
  const entryId = newId();
  const emails = await prisma.$transaction(async (tx) => {
    let voteId: string | null = null;
    if (needsVote) {
      voteId = newId();
      await tx.vote.create({
        data: {
          id: voteId,
          businessId,
          kind: SUBJECTS.expense.kind,
          subject: "expense",
          thresholdBp: SUBJECTS.expense.thresholdBp,
          title: "Расход выше лимита",
          payload: { ledgerEntryId: entryId, amountMinor: input.amountMinor.toString() },
          createdBy: user.id,
        },
      });
    }
    await tx.ledgerEntry.create({
      data: {
        id: entryId,
        businessId,
        type: input.type,
        amountMinor: input.amountMinor,
        occurredOn,
        category: input.category.trim(),
        comment: input.comment.trim(),
        authorId: user.id,
        correctsEntryId: input.correctsEntryId ?? null,
        correctionReason: input.correctionReason?.trim() ?? null,
        voteId,
        clientMutationId: input.clientMutationId ?? null,
        receiptFileId: input.receiptFileId ?? null,
      },
    });
    await audit(tx, {
      businessId,
      actorType: "user",
      actorId: user.id,
      action: needsVote ? "ledger.pending" : "ledger.posted",
      payload: { entryId, type: input.type, amountMinor: input.amountMinor.toString() },
    });
    if (!needsVote || !voteId) return [];
    const partners = await activePartners(tx, businessId);
    return notify(
      tx,
      partners.map((partner) => partner.userId),
      "spend_approval",
      (person) => ({
        title: tr(person.locale, "Расход ждёт голосования", "Expense is waiting for a vote"),
        body: tr(person.locale, input.category, input.category),
      }),
      { businessId, voteId },
    );
  });
  return finish(emails, entryId);
}
