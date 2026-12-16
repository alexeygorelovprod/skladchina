import { launchBlockers, sharesByContribution, utcToday, endOfPeriod, dateToUtc } from "@skladchina/domain";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { activePartners, isPartnerRole, loadMember, normalizeShares, requireActiveUser } from "./access.js";
import { audit, finish, notify, tr, type OutboundEmail } from "./mail.js";
import { makeCode, newId } from "./ids.js";
import { insertShareTable } from "./shares.js";

async function confirmedAmounts(businessId: string) {
  const partners = await activePartners(prisma, businessId);
  const contributions = await prisma.contribution.findMany({ where: { businessId, confirmedAt: { not: null } } });
  return partners.map((partner) => ({
    id: partner.id,
    amountMinor: contributions.filter((item) => item.membershipId === partner.id).reduce((sum, item) => sum + item.amountMinor, 0n),
  }));
}

async function rebuildContributionShares(businessId: string, tx: Parameters<typeof insertShareTable>[0]): Promise<void> {
  const business = await tx.business.findUnique({ where: { id: businessId } });
  if (!business || business.shareMode !== "by_contribution" || business.status !== "draft") return;
  const partners = await activePartners(tx, businessId);
  const contributions = await tx.contribution.findMany({ where: { businessId, confirmedAt: { not: null } } });
  const items = partners.map((partner) => ({
    id: partner.id,
    amountMinor: contributions
      .filter((item) => item.membershipId === partner.id)
      .reduce((sum, item) => sum + item.amountMinor, 0n),
  }));
  if (items.every((item) => item.amountMinor <= 0n)) return;
  const shares = sharesByContribution(items).map((share) => ({ membershipId: share.id, shareBp: share.shareBp }));
  await insertShareTable(tx, businessId, shares);
  await audit(tx, {
    businessId,
    actorType: "system",
    action: "shares.proposed",
    payload: { mode: "by_contribution", shares },
  });
}

export async function createBusiness(
  userId: string,
  input: {
    name: string;
    currency: string;
    shareMode: "fixed" | "by_contribution";
    reserveRateBp: number;
    spendLimitMinor: bigint;
    periodKind: "month" | "quarter";
  },
): Promise<string> {
  const user = await requireActiveUser(userId);
  const { assertMaintenanceOff } = await import("./access.js");
  await assertMaintenanceOff();
  const businessId = newId();
  await prisma.$transaction(async (tx) => {
    await tx.business.create({
      data: {
        id: businessId,
        name: input.name,
        currency: input.currency,
        shareMode: input.shareMode,
        reserveRateBp: input.reserveRateBp,
        spendLimitMinor: input.spendLimitMinor,
        periodKind: input.periodKind,
        founderUserId: user.id,
      },
    });
    await tx.membership.create({
      data: { id: newId(), businessId, userId: user.id, role: "founder", status: "active" },
    });
    await audit(tx, { businessId, actorType: "user", actorId: user.id, action: "business.created", payload: { name: input.name } });
  });
  return businessId;
}

export async function updateDraft(
  userId: string,
  businessId: string,
  patch: { name?: string; reserveRateBp?: number; spendLimitMinor?: bigint; periodKind?: "month" | "quarter" },
): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (membership.role !== "founder") throw new AppError(403, "FOUNDER_ONLY");
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  await prisma.business.update({
    where: { id: businessId },
    data: {
      name: patch.name,
      reserveRateBp: patch.reserveRateBp,
      spendLimitMinor: patch.spendLimitMinor,
      periodKind: patch.periodKind,
    },
  });
  await prisma.$transaction((tx) =>
    audit(tx, { businessId, actorType: "user", actorId: userId, action: "business.updated", payload: {} }),
  );
}

export async function createInvitation(
  userId: string,
  businessId: string,
  input: { email?: string | null; role: "partner" | "observer" },
): Promise<string> {
  const { business, membership, user } = await loadMember(userId, businessId, { write: true });
  if (membership.role !== "founder") throw new AppError(403, "FOUNDER_ONLY");
  if (input.role === "partner" && business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  const email = input.email?.trim().toLowerCase() || null;
  const code = makeCode();
  const emails = await prisma.$transaction(async (tx) => {
    await tx.invitation.create({
      data: {
        id: newId(),
        businessId,
        code,
        email,
        role: input.role,
        createdBy: user.id,
        expiresAt: new Date(Date.now() + 14 * 24 * 3600 * 1000),
      },
    });
    await audit(tx, {
      businessId,
      actorType: "user",
      actorId: user.id,
      action: "member.invited",
      payload: { code, email, role: input.role },
    });
    if (!email) return [];
    const invited = await tx.user.findUnique({ where: { email } });
    if (!invited || invited.status !== "active") return [];
    return notify(tx, [invited.id], "invite", (person) => ({
      title: tr(person.locale, `Приглашение в «${business.name}»`, `Invitation to “${business.name}”`),
      body: tr(person.locale, `Код приглашения: ${code}`, `Invitation code: ${code}`),
    }), { code, businessId });
  });
  return finish(emails, code);
}

export async function previewInvitation(userId: string, code: string) {
  await requireActiveUser(userId);
  const invite = await prisma.invitation.findUnique({ where: { code }, include: { business: true } });
  if (!invite || invite.acceptedAt) throw new AppError(404, "NOT_FOUND");
  if (invite.expiresAt.getTime() < Date.now()) throw new AppError(410, "INVITE_EXPIRED");
  return { code: invite.code, businessName: invite.business.name, role: invite.role, email: invite.email };
}

export async function acceptInvitation(userId: string, code: string): Promise<string> {
  const user = await requireActiveUser(userId);
  const { assertMaintenanceOff } = await import("./access.js");
  await assertMaintenanceOff();
  const invite = await prisma.invitation.findUnique({ where: { code }, include: { business: true } });
  if (!invite || invite.acceptedAt) throw new AppError(404, "NOT_FOUND");
  if (invite.expiresAt.getTime() < Date.now()) throw new AppError(410, "INVITE_EXPIRED");
  if (invite.business.isDemo) throw new AppError(403, "DEMO_READONLY");
  if (invite.business.status === "frozen") throw new AppError(423, "BUSINESS_FROZEN");
  if (invite.business.status === "closed") throw new AppError(423, "BUSINESS_CLOSED");
  if (invite.role !== "observer" && invite.business.status !== "draft" && !invite.viaVote) {
    throw new AppError(409, "NOT_DRAFT");
  }
  if (invite.email && invite.email !== user.email) throw new AppError(403, "INVITE_EMAIL");
  const existing = await prisma.membership.findUnique({
    where: { businessId_userId: { businessId: invite.businessId, userId } },
  });
  if (existing) throw new AppError(409, "ALREADY_MEMBER");
  const emails = await prisma.$transaction(async (tx) => {
    await tx.membership.create({
      data: {
        id: newId(),
        businessId: invite.businessId,
        userId,
        role: invite.role === "observer" ? "observer" : "partner",
        status: "active",
      },
    });
    await tx.invitation.update({
      where: { id: invite.id },
      data: { acceptedAt: new Date(), acceptedBy: userId },
    });
    await audit(tx, {
      businessId: invite.businessId,
      actorType: "user",
      actorId: userId,
      action: "member.joined",
      payload: { role: invite.role },
    });
    const partners = await activePartners(tx, invite.businessId);
    return notify(tx, partners.map((partner) => partner.userId), "invite", (person) => ({
      title: tr(person.locale, `${user.displayName} в деле`, `${user.displayName} joined`),
      body: tr(person.locale, `Новый участник в «${invite.business.name}»`, `New member in “${invite.business.name}”`),
    }), { businessId: invite.businessId });
  });
  return finish(emails, invite.businessId);
}

export async function addContribution(
  userId: string,
  businessId: string,
  input: { kind: "money" | "property" | "work"; amountMinor: bigint; description: string },
): Promise<string> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  if (input.amountMinor <= 0n) throw new AppError(400, "BAD_MONEY");
  const partners = await activePartners(prisma, businessId);
  const contributionId = newId();
  const immediate = input.kind === "money" || partners.length === 1;
  await prisma.$transaction(async (tx) => {
    await tx.contribution.create({
      data: {
        id: contributionId,
        businessId,
        membershipId: membership.id,
        kind: input.kind,
        amountMinor: input.amountMinor,
        description: input.description,
        confirmedAt: immediate ? new Date() : null,
        confirmations:
          input.kind === "money"
            ? undefined
            : { create: { id: newId(), membershipId: membership.id } },
      },
    });
    await audit(tx, {
      businessId,
      actorType: "user",
      actorId: userId,
      action: "contribution.added",
      payload: { contributionId, kind: input.kind, amountMinor: input.amountMinor.toString() },
    });
    if (immediate) await rebuildContributionShares(businessId, tx);
  });
  return contributionId;
}

export async function confirmContribution(userId: string, contributionId: string): Promise<void> {
  const contribution = await prisma.contribution.findUnique({ where: { id: contributionId } });
  if (!contribution) throw new AppError(404, "NOT_FOUND");
  const { business, membership } = await loadMember(userId, contribution.businessId, { write: true });
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  if (contribution.confirmedAt) return;
  await prisma.$transaction(async (tx) => {
    const existing = await tx.contributionConfirmation.findUnique({
      where: { contributionId_membershipId: { contributionId, membershipId: membership.id } },
    });
    if (!existing) {
      await tx.contributionConfirmation.create({
        data: { id: newId(), contributionId, membershipId: membership.id },
      });
    }
    const partners = await activePartners(tx, business.id);
    const confirmations = await tx.contributionConfirmation.findMany({ where: { contributionId } });
    const partnerIds = new Set(partners.map((partner) => partner.id));
    const confirmedIds = new Set(confirmations.map((item) => item.membershipId));
    const complete = [...partnerIds].every((id) => confirmedIds.has(id));
    if (!complete) return;
    await tx.contribution.update({ where: { id: contributionId }, data: { confirmedAt: new Date() } });
    await audit(tx, {
      businessId: business.id,
      actorType: "user",
      actorId: userId,
      action: "contribution.confirmed",
      payload: { contributionId },
    });
    await rebuildContributionShares(business.id, tx);
  });
}

export async function setFixedShares(
  userId: string,
  businessId: string,
  shares: { membershipId: string; shareBp: number }[],
): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (membership.role !== "founder") throw new AppError(403, "FOUNDER_ONLY");
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  if (business.shareMode !== "fixed") throw new AppError(409, "SHARE_MODE");
  const partners = await activePartners(prisma, businessId);
  const normalized = normalizeShares(shares, partners.map((partner) => partner.id));
  await prisma.$transaction(async (tx) => {
    await insertShareTable(tx, businessId, normalized);
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "shares.proposed", payload: { shares: normalized } });
  });
}

export async function recalculateShares(userId: string, businessId: string): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (membership.role !== "founder") throw new AppError(403, "FOUNDER_ONLY");
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  if (business.shareMode !== "by_contribution") throw new AppError(409, "SHARE_MODE");
  const items = await confirmedAmounts(businessId);
  if (items.every((item) => item.amountMinor <= 0n)) throw new AppError(409, "NO_CONTRIBUTIONS");
  await prisma.$transaction(async (tx) => {
    await rebuildContributionShares(businessId, tx);
  });
}

export async function acceptShares(userId: string, businessId: string): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (business.status !== "draft") throw new AppError(409, "NOT_DRAFT");
  if (!isPartnerRole(membership.role)) throw new AppError(403, "OBSERVER_READONLY");
  const table = await prisma.shareTable.findFirst({
    where: { businessId },
    orderBy: { version: "desc" },
    include: { lines: true },
  });
  if (!table || !table.lines.some((line) => line.membershipId === membership.id)) {
    throw new AppError(409, "NO_SHARE_TABLE");
  }
  await prisma.shareAcceptance.create({
    data: { id: newId(), shareTableId: table.id, membershipId: membership.id },
  }).catch((error: { code?: string }) => {
    if (error.code !== "P2002") throw error;
  });
  await prisma.$transaction((tx) =>
    audit(tx, { businessId, actorType: "user", actorId: userId, action: "shares.accepted", payload: { shareTableId: table.id } }),
  );
}

export async function launchState(businessId: string) {
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(404, "NOT_FOUND");
  const partners = await activePartners(prisma, businessId);
  const contributions = await prisma.contribution.findMany({ where: { businessId } });
  const table = await prisma.shareTable.findFirst({
    where: { businessId },
    orderBy: { version: "desc" },
    include: { lines: true, acceptances: true },
  });
  return {
    business,
    partners,
    blockers: launchBlockers({
      status: business.status,
      partnerIds: partners.map((partner) => partner.id),
      contributions: contributions.map((item) => ({ membershipId: item.membershipId, confirmed: item.confirmedAt !== null })),
      lines: table ? table.lines.map((line) => ({ membershipId: line.membershipId, shareBp: line.shareBp })) : null,
      acceptedIds: table ? table.acceptances.map((item) => item.membershipId) : [],
    }),
    table,
  };
}

export async function launchBusiness(userId: string, businessId: string): Promise<void> {
  const { membership } = await loadMember(userId, businessId, { write: true });
  if (!isPartnerRole(membership.role)) throw new AppError(403, "FORBIDDEN");
  const state = await launchState(businessId);
  if (state.blockers.length > 0) throw new AppError(409, state.blockers[0]);
  const startsOn = utcToday();
  const endsOn = endOfPeriod(startsOn, state.business.periodKind === "quarter" ? "quarter" : "month");
  await prisma.$transaction(async (tx) => {
    for (const line of state.table?.lines ?? []) {
      await tx.membership.update({ where: { id: line.membershipId }, data: { shareBp: line.shareBp } });
    }
    await tx.business.update({
      where: { id: businessId },
      data: {
        status: "active",
        launchedAt: new Date(),
        periodStartsOn: dateToUtc(startsOn),
        periodEndsOn: dateToUtc(endsOn),
      },
    });
    await audit(tx, { businessId, actorType: "user", actorId: userId, action: "business.launched", payload: { startsOn, endsOn } });
  });
}

export async function proposeFounderTransfer(userId: string, businessId: string, membershipId: string): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (membership.role !== "founder") throw new AppError(403, "FOUNDER_ONLY");
  const target = await prisma.membership.findFirst({
    where: { id: membershipId, businessId, status: "active", role: "partner" },
  });
  if (!target) throw new AppError(400, "TARGET_INVALID");
  await prisma.business.update({ where: { id: business.id }, data: { pendingFounderMembershipId: target.id } });
  await prisma.$transaction((tx) =>
    audit(tx, {
      businessId,
      actorType: "user",
      actorId: userId,
      action: "founder.transfer.proposed",
      payload: { membershipId },
    }),
  );
}

export async function acceptFounderTransfer(userId: string, businessId: string): Promise<void> {
  const { business, membership } = await loadMember(userId, businessId, { write: true });
  if (business.pendingFounderMembershipId !== membership.id) throw new AppError(409, "TRANSFER_PENDING");
  const founder = await prisma.membership.findFirst({ where: { businessId, role: "founder", status: "active" } });
  if (!founder) throw new AppError(404, "NOT_FOUND");
  const emails: OutboundEmail[] = [];
  await prisma.$transaction(async (tx) => {
    await tx.membership.update({ where: { id: founder.id }, data: { role: "partner" } });
    await tx.membership.update({ where: { id: membership.id }, data: { role: "founder" } });
    await tx.business.update({
      where: { id: businessId },
      data: { founderUserId: userId, pendingFounderMembershipId: null },
    });
    await audit(tx, {
      businessId,
      actorType: "user",
      actorId: userId,
      action: "founder.transfer.completed",
      payload: { membershipId: membership.id },
    });
  });
  finish(emails, null);
}
