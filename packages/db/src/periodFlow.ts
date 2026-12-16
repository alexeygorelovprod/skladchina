import {
  addUtcDays,
  computeProfit,
  dateToUtc,
  formatUtcDate,
  nextPeriodRange,
  utcToday,
} from "@skladchina/domain";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { activePartners, isPartnerRole, loadMember } from "./access.js";
import { audit, finish, notify, tr, type OutboundEmail } from "./mail.js";
import { newId } from "./ids.js";
import { ledgerStatus } from "./ledgerRules.js";

export async function computeNetAssets(businessId: string): Promise<bigint> {
  const last = await prisma.reportingPeriod.findFirst({
    where: { businessId, status: "confirmed" },
    orderBy: { endsOn: "desc" },
  });
  const end = last ? formatUtcDate(last.endsOn) : utcToday();
  const entries = await prisma.ledgerEntry.findMany({
    where: { businessId },
    include: { vote: { include: { decision: true } } },
  });
  let net = 0n;
  for (const entry of entries) {
    if (ledgerStatus(entry.voteId, entry.vote?.decision ?? null) !== "posted") continue;
    if (formatUtcDate(entry.occurredOn) > end) continue;
    net += entry.type === "income" ? entry.amountMinor : -entry.amountMinor;
  }
  if (last) {
    const payouts = await prisma.payout.findMany({ where: { periodId: last.id, status: { not: "confirmed" } } });
    for (const payout of payouts) net -= payout.amountMinor;
  }
  const exits = await prisma.exitSettlement.findMany({ where: { businessId, status: { not: "confirmed" } } });
  for (const exit of exits) net -= exit.amountMinor;
  return net;
}

function belongs(
  entry: { voteId: string | null; occurredOn: Date; createdAt: Date; vote: { decision: { result: string; createdAt: Date } | null } | null },
  startsOn: string,
  endsOn: string,
  previousConfirmedAt: Date | null,
): boolean {
  const decision = entry.vote?.decision ?? null;
  if (ledgerStatus(entry.voteId, decision) !== "posted") return false;
  const occurred = formatUtcDate(entry.occurredOn);
  if (occurred > endsOn) return false;
  if (occurred >= startsOn) return true;
  const visibleAt = decision?.createdAt ?? entry.createdAt;
  if (!previousConfirmedAt) return true;
  return visibleAt > previousConfirmedAt;
}

export async function calculatePeriod(businessId: string, early: boolean, actorId: string | null): Promise<string> {
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business || business.isDemo) throw new AppError(403, "DEMO_READONLY");
  if (business.status !== "active") throw new AppError(409, "NOT_ACTIVE");
  if (!business.periodStartsOn || !business.periodEndsOn) throw new AppError(409, "NOT_ACTIVE");
  const startsOn = formatUtcDate(business.periodStartsOn);
  let endsOn = formatUtcDate(business.periodEndsOn);
  const today = utcToday();
  if (endsOn >= today) {
    if (!early) throw new AppError(409, "PERIOD_NOT_ENDED");
    endsOn = today < startsOn ? startsOn : today;
  }
  const periodId = newId();
  const emails = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${businessId}))`;
    const open = await tx.reportingPeriod.findFirst({ where: { businessId, status: "calculated" } });
    if (open) return { id: open.id, emails: [] as OutboundEmail[] };
    const partners = await activePartners(tx, businessId);
    if (partners.reduce((sum, partner) => sum + partner.shareBp, 0) !== 10_000) throw new AppError(409, "SHARE_SUM");
    const entries = await tx.ledgerEntry.findMany({
      where: { businessId },
      include: { vote: { include: { decision: true } } },
    });
    const previous = await tx.reportingPeriod.findFirst({
      where: { businessId, status: "confirmed" },
      orderBy: { endsOn: "desc" },
    });
    let income = 0n;
    let expense = 0n;
    for (const entry of entries) {
      if (!belongs(entry, startsOn, endsOn, previous?.confirmedAt ?? null)) continue;
      if (entry.type === "income") income += entry.amountMinor;
      else expense += entry.amountMinor;
    }
    const profit = computeProfit({
      incomeMinor: income,
      expenseMinor: expense,
      lossCarryMinor: business.lossCarryMinor,
      reserveRateBp: business.reserveRateBp,
      partners: partners.map((partner) => ({ id: partner.id, shareBp: partner.shareBp })),
    });
    await tx.reportingPeriod.create({
      data: {
        id: periodId,
        businessId,
        startsOn: dateToUtc(startsOn),
        endsOn: dateToUtc(endsOn),
        status: "calculated",
        incomeMinor: income,
        expenseMinor: expense,
        lossCarryInMinor: business.lossCarryMinor,
        profitMinor: profit.profitMinor,
        reserveMinor: profit.reserveMinor,
        distributableMinor: profit.distributableMinor,
        remainderMinor: profit.remainderMinor,
        lossCarryOutMinor: profit.lossCarryOutMinor,
      },
    });
    await audit(tx, {
      businessId,
      actorType: actorId ? "user" : "system",
      actorId,
      action: "period.calculated",
      payload: { periodId, profitMinor: profit.profitMinor.toString() },
    });
    const outbound = await notify(tx, partners.map((partner) => partner.userId), "period_end", (person) => ({
      title: tr(person.locale, "Период посчитан", "Period calculated"),
      body: tr(person.locale, "Подтвердите расчёт распределения.", "Confirm the distribution."),
    }), { periodId, businessId });
    return { id: periodId, emails: outbound };
  });
  finish(emails.emails, null);
  return emails.id;
}

export async function calculatePeriodForMember(userId: string, businessId: string, early: boolean): Promise<string> {
  await loadMember(userId, businessId, { write: true });
  return calculatePeriod(businessId, early, userId);
}

export async function confirmPeriod(userId: string, periodId: string): Promise<void> {
  const period = await prisma.reportingPeriod.findUnique({ where: { id: periodId }, include: { business: true } });
  if (!period) throw new AppError(404, "NOT_FOUND");
  const { membership } = await loadMember(userId, period.businessId, { write: true });
  if (!isPartnerRole(membership.role)) throw new AppError(403, "FORBIDDEN");
  if (period.status === "confirmed") return;
  const emails = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${periodId}))`;
    const current = await tx.reportingPeriod.findUnique({ where: { id: periodId } });
    if (!current || current.status === "confirmed") return [];
    const already = await tx.periodConfirmation.findUnique({
      where: { periodId_membershipId: { periodId, membershipId: membership.id } },
    });
    if (!already) {
      await tx.periodConfirmation.create({ data: { id: newId(), periodId, membershipId: membership.id } });
    }
    const partners = await activePartners(tx, period.businessId);
    const confirmations = await tx.periodConfirmation.findMany({ where: { periodId } });
    const confirmed = new Set(confirmations.map((item) => item.membershipId));
    if (!partners.every((partner) => confirmed.has(partner.id))) return [];
    const profit = computeProfit({
      incomeMinor: current.incomeMinor,
      expenseMinor: current.expenseMinor,
      lossCarryMinor: current.lossCarryInMinor,
      reserveRateBp: period.business.reserveRateBp,
      partners: partners.map((partner) => ({ id: partner.id, shareBp: partner.shareBp })),
    });
    for (const payout of profit.payouts) {
      if (payout.amountMinor <= 0n) continue;
      await tx.payout.create({
        data: { id: newId(), periodId, membershipId: payout.id, amountMinor: payout.amountMinor, status: "obligated" },
      });
    }
    const next = nextPeriodRange(formatUtcDate(current.endsOn), period.business.periodKind === "quarter" ? "quarter" : "month");
    await tx.business.update({
      where: { id: period.businessId },
      data: {
        lossCarryMinor: profit.lossCarryOutMinor,
        reserveBalanceMinor: period.business.reserveBalanceMinor + profit.reserveMinor,
        periodStartsOn: dateToUtc(next.startsOn),
        periodEndsOn: dateToUtc(next.endsOn),
      },
    });
    await tx.reportingPeriod.update({
      where: { id: periodId },
      data: { status: "confirmed", confirmedAt: new Date() },
    });
    await audit(tx, {
      businessId: period.businessId,
      actorType: "user",
      actorId: userId,
      action: "period.confirmed",
      payload: { periodId },
    });
    const outbound: OutboundEmail[] = [];
    for (const payout of profit.payouts) {
      const partner = partners.find((item) => item.id === payout.id);
      if (!partner) continue;
      outbound.push(
        ...(await notify(tx, [partner.userId], "payout", (person) => ({
          title: tr(person.locale, "Новая выплата", "New payout"),
          body: tr(person.locale, "По периоду появилось обязательство.", "A payout obligation was created."),
        }), { periodId, businessId: period.businessId })),
      );
    }
    return outbound;
  });
  finish(emails, null);
}

async function settlementActor(userId: string, businessId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status !== "active") throw new AppError(403, "USER_BLOCKED");
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business || business.isDemo) throw new AppError(403, "DEMO_READONLY");
  if (business.status === "frozen") throw new AppError(423, "BUSINESS_FROZEN");
  if (business.status !== "active" && business.status !== "closed") throw new AppError(409, "NOT_ACTIVE");
  const membership = await prisma.membership.findUnique({ where: { businessId_userId: { businessId, userId } } });
  if (!membership || (membership.status !== "active" && membership.status !== "exited")) throw new AppError(403, "NOT_A_MEMBER");
  return { user, business, membership };
}

export async function markPayoutPaid(userId: string, payoutId: string): Promise<void> {
  const payout = await prisma.payout.findUnique({ where: { id: payoutId }, include: { period: true } });
  if (!payout) throw new AppError(404, "NOT_FOUND");
  const { membership } = await settlementActor(userId, payout.period.businessId);
  if (payout.status !== "obligated") throw new AppError(409, "PAYOUT_STATE");
  const recipient = await prisma.membership.findUnique({ where: { id: payout.membershipId } });
  if (!recipient) throw new AppError(404, "NOT_FOUND");
  const partners = await activePartners(prisma, payout.period.businessId);
  const others = partners.filter((partner) => partner.userId !== recipient.userId);
  if (!isPartnerRole(membership.role) || membership.status !== "active") throw new AppError(403, "FORBIDDEN");
  if (others.length > 0 && membership.userId === recipient.userId) throw new AppError(403, "FORBIDDEN");
  await prisma.payout.update({
    where: { id: payoutId },
    data: { status: "marked_paid", markedPaidBy: userId, markedPaidAt: new Date() },
  });
  const emails = await prisma.$transaction(async (tx) => {
    await audit(tx, {
      businessId: payout.period.businessId,
      actorType: "user",
      actorId: userId,
      action: "payout.marked",
      payload: { payoutId },
    });
    return notify(tx, [recipient.userId], "payout", (person) => ({
      title: tr(person.locale, "Выплату отметили", "Payout marked as sent"),
      body: tr(person.locale, "Подтвердите получение.", "Confirm that you received it."),
    }), { payoutId });
  });
  finish(emails, null);
}

export async function confirmPayoutReceived(userId: string, payoutId: string): Promise<void> {
  const payout = await prisma.payout.findUnique({ where: { id: payoutId }, include: { period: true } });
  if (!payout) throw new AppError(404, "NOT_FOUND");
  await settlementActor(userId, payout.period.businessId);
  const recipient = await prisma.membership.findUnique({ where: { id: payout.membershipId } });
  if (!recipient || recipient.userId !== userId) throw new AppError(403, "FORBIDDEN");
  if (payout.status !== "marked_paid") throw new AppError(409, "PAYOUT_STATE");
  await prisma.payout.update({ where: { id: payoutId }, data: { status: "confirmed", confirmedAt: new Date() } });
  await prisma.$transaction((tx) =>
    audit(tx, {
      businessId: payout.period.businessId,
      actorType: "user",
      actorId: userId,
      action: "payout.confirmed",
      payload: { payoutId },
    }),
  );
}

export async function markExitPaid(userId: string, settlementId: string): Promise<void> {
  const settlement = await prisma.exitSettlement.findUnique({ where: { id: settlementId } });
  if (!settlement) throw new AppError(404, "NOT_FOUND");
  const { membership } = await settlementActor(userId, settlement.businessId);
  if (settlement.status !== "obligated") throw new AppError(409, "PAYOUT_STATE");
  const recipient = await prisma.membership.findUnique({ where: { id: settlement.membershipId } });
  if (!recipient) throw new AppError(404, "NOT_FOUND");
  const partners = await activePartners(prisma, settlement.businessId);
  const others = partners.filter((partner) => partner.userId !== recipient.userId);
  if (!isPartnerRole(membership.role) || membership.status !== "active") throw new AppError(403, "FORBIDDEN");
  if (others.length > 0 && membership.userId === recipient.userId) throw new AppError(403, "FORBIDDEN");
  await prisma.exitSettlement.update({
    where: { id: settlementId },
    data: { status: "marked_paid", markedPaidBy: userId, markedPaidAt: new Date() },
  });
  const emails = await prisma.$transaction(async (tx) => {
    await audit(tx, { businessId: settlement.businessId, actorType: "user", actorId: userId, action: "exit.marked", payload: { settlementId } });
    return notify(tx, [recipient.userId], "payout", (person) => ({
      title: tr(person.locale, "Выплату при выходе отметили", "Exit payout marked as sent"),
      body: tr(person.locale, "Подтвердите получение.", "Confirm that you received it."),
    }), { settlementId });
  });
  finish(emails, null);
}

export async function confirmExitReceived(userId: string, settlementId: string): Promise<void> {
  const settlement = await prisma.exitSettlement.findUnique({ where: { id: settlementId } });
  if (!settlement) throw new AppError(404, "NOT_FOUND");
  await settlementActor(userId, settlement.businessId);
  const recipient = await prisma.membership.findUnique({ where: { id: settlement.membershipId } });
  if (!recipient || recipient.userId !== userId) throw new AppError(403, "FORBIDDEN");
  if (settlement.status !== "marked_paid") throw new AppError(409, "PAYOUT_STATE");
  await prisma.exitSettlement.update({ where: { id: settlementId }, data: { status: "confirmed", confirmedAt: new Date() } });
  await prisma.$transaction((tx) =>
    audit(tx, { businessId: settlement.businessId, actorType: "user", actorId: userId, action: "exit.confirmed", payload: { settlementId } }),
  );
}

export async function calculateDuePeriods(): Promise<void> {
  const today = utcToday();
  const businesses = await prisma.business.findMany({ where: { status: "active", isDemo: false } });
  for (const business of businesses) {
    if (!business.periodEndsOn) continue;
    const endsOn = formatUtcDate(business.periodEndsOn);
    if (endsOn < today) {
      try {
        await calculatePeriod(business.id, false, null);
      } catch (error) {
        console.error("[skladchina][worker] period", business.id, error instanceof Error ? error.message : error);
      }
      continue;
    }
    if (addUtcDays(today, 1) !== endsOn) continue;
    const reminders = await prisma.auditEvent.findMany({
      where: { businessId: business.id, action: "period.reminder" },
      orderBy: { createdAt: "desc" },
      take: 8,
    });
    if (reminders.some((item) => (item.payload as { endsOn?: string }).endsOn === endsOn)) continue;
    const partners = await activePartners(prisma, business.id);
    const emails = await prisma.$transaction(async (tx) => {
      await audit(tx, { businessId: business.id, actorType: "system", action: "period.reminder", payload: { endsOn } });
      return notify(tx, partners.map((partner) => partner.userId), "period_end", (person) => ({
        title: tr(person.locale, "Период скоро закроется", "Period ends tomorrow"),
        body: tr(person.locale, `Дата окончания: ${endsOn}`, `End date: ${endsOn}`),
      }), { businessId: business.id, endsOn });
    });
    finish(emails, null);
  }
}
