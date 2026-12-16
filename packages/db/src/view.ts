import { formatUtcDate } from "@skladchina/domain";
import type { Membership, User } from "@prisma/client";
import { prisma } from "./client.js";
import { AppError } from "./errors.js";
import { isPartnerRole, requireActiveUser } from "./access.js";
import { ledgerStatus } from "./ledgerRules.js";
import { launchState } from "./businessFlow.js";

const money = (value: bigint) => value.toString();
const stamp = (value: Date | null | undefined) => value?.toISOString() ?? null;
const day = (value: Date | null | undefined) => (value ? formatUtcDate(value) : null);

function visibleName(user: { displayName: string; status: string } | undefined): string {
  if (!user || user.status === "deleted" || !user.displayName) return "";
  return user.displayName;
}

export async function listBusinesses(userId: string) {
  await requireActiveUser(userId);
  const memberships = await prisma.membership.findMany({
    where: { userId, status: { in: ["active", "exited"] } },
    include: { business: true },
    orderBy: { createdAt: "desc" },
  });
  return memberships.map((membership) => ({
    id: membership.business.id,
    name: membership.business.name,
    status: membership.business.status,
    currency: membership.business.currency,
    role: membership.role,
    shareBp: membership.shareBp,
    memberStatus: membership.status,
  }));
}

async function buildView(businessId: string, viewer: { user: User; membership: Membership } | null, demo: boolean) {
  const business = await prisma.business.findUnique({ where: { id: businessId } });
  if (!business) throw new AppError(404, "NOT_FOUND");
  const memberships = await prisma.membership.findMany({ where: { businessId }, include: { user: true }, orderBy: { createdAt: "asc" } });
  const names = new Map(memberships.map((membership) => [membership.userId, visibleName(membership.user)]));
  const memberNames = new Map(memberships.map((membership) => [membership.id, visibleName(membership.user)]));
  const state = await launchState(businessId);
  const contributions = await prisma.contribution.findMany({
    where: { businessId },
    include: { confirmations: true },
    orderBy: { createdAt: "asc" },
  });
  const ledger = await prisma.ledgerEntry.findMany({
    where: { businessId },
    include: { vote: { include: { decision: true } } },
    orderBy: { createdAt: "desc" },
  });
  const votes = await prisma.vote.findMany({
    where: { businessId },
    include: { ballots: true, decision: true },
    orderBy: { createdAt: "desc" },
  });
  const periods = await prisma.reportingPeriod.findMany({
    where: { businessId },
    include: { confirmations: true, payouts: true },
    orderBy: { startsOn: "desc" },
  });
  const tasks = await prisma.task.findMany({ where: { businessId }, orderBy: { createdAt: "desc" } });
  const messages = await prisma.chatMessage.findMany({ where: { businessId }, orderBy: { createdAt: "asc" } });
  const files = await prisma.storedFile.findMany({ where: { businessId }, orderBy: { createdAt: "desc" } });
  const auditEvents = await prisma.auditEvent.findMany({ where: { businessId }, orderBy: { createdAt: "desc" }, take: 200 });
  const exits = await prisma.exitSettlement.findMany({ where: { businessId }, orderBy: { createdAt: "desc" } });
  const role = viewer?.membership.role ?? "guest";
  const partner = Boolean(viewer && viewer.membership.status === "active" && isPartnerRole(viewer.membership.role));
  const showPrivate = partner || viewer?.membership.status === "exited";
  const hideSensitive = demo || !showPrivate;
  let liveIncome = 0n;
  let liveExpense = 0n;
  const windowStart = business.periodStartsOn ? formatUtcDate(business.periodStartsOn) : "0000-01-01";
  const windowEnd = business.periodEndsOn ? formatUtcDate(business.periodEndsOn) : "9999-12-31";
  for (const entry of ledger) {
    if (ledgerStatus(entry.voteId, entry.vote?.decision ?? null) !== "posted") continue;
    const occurred = formatUtcDate(entry.occurredOn);
    if (business.status === "active" && (occurred < windowStart || occurred > windowEnd)) continue;
    if (entry.type === "income") liveIncome += entry.amountMinor;
    else liveExpense += entry.amountMinor;
  }
  return {
    business: {
      id: business.id,
      name: business.name,
      currency: business.currency,
      shareMode: business.shareMode,
      reserveRateBp: business.reserveRateBp,
      spendLimitMinor: money(business.spendLimitMinor),
      periodKind: business.periodKind,
      status: business.status,
      lossCarryMinor: money(business.lossCarryMinor),
      reserveBalanceMinor: money(business.reserveBalanceMinor),
      isDemo: business.isDemo,
      periodStartsOn: day(business.periodStartsOn),
      periodEndsOn: day(business.periodEndsOn),
      launchedAt: stamp(business.launchedAt),
      founderUserId: business.founderUserId,
      pendingFounderMembershipId: business.pendingFounderMembershipId,
    },
    me: viewer
      ? {
          membershipId: viewer.membership.id,
          userId: viewer.user.id,
          role: viewer.membership.role,
          status: viewer.membership.status,
          shareBp: viewer.membership.shareBp,
        }
      : null,
    members: memberships.map((membership) => ({
      id: membership.id,
      userId: membership.userId,
      role: membership.role,
      status: membership.status,
      shareBp: membership.shareBp,
      displayName: visibleName(membership.user),
      email: demo ? null : membership.user.email,
    })),
    shareTable: state.table
      ? {
          id: state.table.id,
          version: state.table.version,
          lines: state.table.lines.map((line) => ({
            membershipId: line.membershipId,
            shareBp: line.shareBp,
            displayName: memberNames.get(line.membershipId) ?? "",
          })),
          acceptedMembershipIds: state.table.acceptances.map((item) => item.membershipId),
        }
      : null,
    launchBlockers: state.blockers,
    contributions: contributions.map((item) => ({
      id: item.id,
      membershipId: item.membershipId,
      displayName: memberNames.get(item.membershipId) ?? "",
      kind: item.kind,
      amountMinor: money(item.amountMinor),
      description: item.description,
      confirmedAt: stamp(item.confirmedAt),
      confirmations: item.confirmations.map((confirmation) => confirmation.membershipId),
    })),
    live: { incomeMinor: money(liveIncome), expenseMinor: money(liveExpense) },
    ledger: ledger.map((entry) => ({
      id: entry.id,
      type: entry.type,
      amountMinor: money(entry.amountMinor),
      occurredOn: day(entry.occurredOn),
      category: entry.category,
      comment: entry.comment,
      authorName: entry.authorId ? names.get(entry.authorId) ?? "" : "",
      status: ledgerStatus(entry.voteId, entry.vote?.decision ?? null),
      correctsEntryId: entry.correctsEntryId,
      correctionReason: entry.correctionReason,
      voteId: entry.voteId,
      createdAt: entry.createdAt.toISOString(),
    })),
    votes: hideSensitive
      ? []
      : votes.map((vote) => ({
          id: vote.id,
          kind: vote.kind,
          subject: vote.subject,
          thresholdBp: vote.thresholdBp,
          payload: vote.payload,
          createdAt: vote.createdAt.toISOString(),
          status: vote.decision?.result ?? "open",
          yesBp: vote.decision?.yesBp ?? vote.ballots.filter((ballot) => ballot.choice === "yes").reduce((sum, ballot) => sum + ballot.shareBp, 0),
          noBp: vote.decision?.noBp ?? vote.ballots.filter((ballot) => ballot.choice === "no").reduce((sum, ballot) => sum + ballot.shareBp, 0),
          quorumBp: vote.decision?.quorumBp ?? vote.ballots.filter((ballot) => ballot.choice !== "skip").reduce((sum, ballot) => sum + ballot.shareBp, 0),
          myChoice: vote.ballots.find((ballot) => ballot.membershipId === viewer?.membership.id)?.choice ?? null,
        })),
    periods: periods.map((period) => ({
      id: period.id,
      startsOn: day(period.startsOn),
      endsOn: day(period.endsOn),
      status: period.status,
      incomeMinor: money(period.incomeMinor),
      expenseMinor: money(period.expenseMinor),
      lossCarryInMinor: money(period.lossCarryInMinor),
      profitMinor: money(period.profitMinor),
      reserveMinor: money(period.reserveMinor),
      distributableMinor: money(period.distributableMinor),
      remainderMinor: money(period.remainderMinor),
      lossCarryOutMinor: money(period.lossCarryOutMinor),
      confirmations: period.confirmations.map((item) => item.membershipId),
      payouts: period.payouts.map((payout) => ({
        id: payout.id,
        membershipId: payout.membershipId,
        userId: memberships.find((membership) => membership.id === payout.membershipId)?.userId ?? "",
        displayName: memberNames.get(payout.membershipId) ?? "",
        amountMinor: money(payout.amountMinor),
        status: payout.status,
      })),
    })),
    exitSettlements: exits.map((exit) => ({
      id: exit.id,
      membershipId: exit.membershipId,
      userId: memberships.find((membership) => membership.id === exit.membershipId)?.userId ?? "",
      displayName: memberNames.get(exit.membershipId) ?? "",
      amountMinor: money(exit.amountMinor),
      status: exit.status,
    })),
    tasks: hideSensitive
      ? []
      : tasks.map((task) => ({
          id: task.id,
          title: task.title,
          description: task.description,
          assigneeId: task.assigneeId,
          assigneeName: memberNames.get(task.assigneeId) ?? "",
          dueOn: day(task.dueOn),
          status: task.status,
          costMinor: task.costMinor === null ? null : money(task.costMinor),
          createdBy: task.createdBy,
        })),
    messages: hideSensitive
      ? []
      : messages.map((message) => ({
          id: message.id,
          body: message.body,
          authorName: message.authorId ? names.get(message.authorId) ?? "" : "",
          createdAt: message.createdAt.toISOString(),
        })),
    files: files.map((file) => ({
      id: file.id,
      name: file.name,
      mime: file.mime,
      size: file.size,
      sha256: file.sha256,
      createdAt: file.createdAt.toISOString(),
    })),
    audit: hideSensitive
      ? []
      : auditEvents.map((event) => ({
          id: event.id,
          action: event.action,
          actorType: event.actorType,
          payload: event.payload,
          createdAt: event.createdAt.toISOString(),
        })),
    capabilities: {
      role,
      canWrite: partner && !business.isDemo && business.status !== "frozen" && business.status !== "closed",
      canManageDraft: viewer?.membership.role === "founder" && business.status === "draft",
      canLaunch: partner && state.blockers.length === 0,
      canVote: partner && business.status === "active" && (viewer?.membership.shareBp ?? 0) > 0,
      canChat: partner && business.status !== "frozen" && business.status !== "closed",
      canSeePrivate: showPrivate && !demo,
    },
  };
}

export async function getBusinessView(userId: string, businessId: string) {
  const user = await requireActiveUser(userId);
  const membership = await prisma.membership.findUnique({ where: { businessId_userId: { businessId, userId } } });
  if (!membership || (membership.status !== "active" && membership.status !== "exited")) throw new AppError(403, "NOT_A_MEMBER");
  return buildView(businessId, { user, membership }, false);
}

export async function getDemoView() {
  const business = await prisma.business.findFirst({ where: { isDemo: true }, orderBy: { createdAt: "asc" } });
  if (!business) throw new AppError(404, "NOT_FOUND");
  return buildView(business.id, null, true);
}
