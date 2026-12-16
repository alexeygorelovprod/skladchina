export const SHARE_TOTAL_BP = 10_000;
export const QUORUM_BP = 5_000;
export const ORDINARY_THRESHOLD_BP = 5_000;
export const MATERIAL_THRESHOLD_BP = 7_500;
export const DEFAULT_RESERVE_RATE_BP = 1_000;

export const SUBJECTS = {
  expense: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  task_rules: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  period_rules: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  reserve_rate: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  spend_limit: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  observer_appoint: { kind: "ordinary", thresholdBp: ORDINARY_THRESHOLD_BP },
  share_change: { kind: "material", thresholdBp: MATERIAL_THRESHOLD_BP },
  admit_partner: { kind: "material", thresholdBp: MATERIAL_THRESHOLD_BP },
  exclude_partner: { kind: "material", thresholdBp: MATERIAL_THRESHOLD_BP },
  close_business: { kind: "material", thresholdBp: MATERIAL_THRESHOLD_BP },
  work_contribution: { kind: "material", thresholdBp: MATERIAL_THRESHOLD_BP },
} as const;

export type VoteSubject = keyof typeof SUBJECTS;

export class DomainError extends Error {
  constructor(public code: string) {
    super(code);
    this.name = "DomainError";
  }
}

const MONEY_CAP = 1_000_000_000_000_000n;

export function parseMoneyToMinor(input: string): bigint {
  const raw = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw new DomainError("BAD_MONEY");
  const [whole, frac = ""] = raw.split(".");
  const minor = BigInt(whole) * 100n + BigInt((frac + "00").slice(0, 2));
  if (minor > MONEY_CAP) throw new DomainError("MONEY_TOO_BIG");
  return minor;
}

export function formatMinor(minor: bigint, currency: string, locale: string): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, "0");
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, locale.startsWith("en") ? "," : " ");
  const sep = locale.startsWith("en") ? "." : ",";
  return `${negative ? "-" : ""}${grouped}${sep}${frac} ${currency}`;
}

/** Half-up integer division for non-negative values. */
export function roundDivHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new DomainError("DIV_ZERO");
  if (numerator < 0n) throw new DomainError("NEGATIVE");
  return (numerator + denominator / 2n) / denominator;
}

export function sharesByContribution(items: { id: string; amountMinor: bigint }[]): { id: string; shareBp: number }[] {
  if (items.length === 0) throw new DomainError("NO_PARTNERS");
  if (items.some((item) => item.amountMinor < 0n)) throw new DomainError("NEGATIVE");
  const total = items.reduce((sum, item) => sum + item.amountMinor, 0n);
  if (total <= 0n) throw new DomainError("NO_CONTRIBUTIONS");
  const rows = items.map((item) => ({
    id: item.id,
    amountMinor: item.amountMinor,
    shareBp: Number(roundDivHalfUp(item.amountMinor * BigInt(SHARE_TOTAL_BP), total)),
  }));
  const diff = SHARE_TOTAL_BP - rows.reduce((sum, row) => sum + row.shareBp, 0);
  if (diff !== 0) {
    const winner = [...rows].sort((a, b) => {
      if (a.amountMinor !== b.amountMinor) return a.amountMinor > b.amountMinor ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    })[0];
    const target = rows.find((row) => row.id === winner.id);
    if (!target) throw new DomainError("NO_PARTNERS");
    target.shareBp += diff;
  }
  return rows.map(({ id, shareBp }) => ({ id, shareBp }));
}

export function assertShareSum(shares: number[]): void {
  if (shares.some((share) => !Number.isInteger(share) || share < 0)) throw new DomainError("BAD_SHARE");
  const sum = shares.reduce((total, share) => total + share, 0);
  if (sum !== SHARE_TOTAL_BP) throw new DomainError("SHARE_SUM");
}

export type ProfitInput = {
  incomeMinor: bigint;
  expenseMinor: bigint;
  lossCarryMinor: bigint;
  reserveRateBp: number;
  partners: { id: string; shareBp: number }[];
};

export type ProfitResult = {
  profitMinor: bigint;
  reserveMinor: bigint;
  distributableMinor: bigint;
  remainderMinor: bigint;
  lossCarryOutMinor: bigint;
  payouts: { id: string; amountMinor: bigint }[];
};

export function computeProfit(input: ProfitInput): ProfitResult {
  if (!Number.isInteger(input.reserveRateBp) || input.reserveRateBp < 0 || input.reserveRateBp > SHARE_TOTAL_BP) {
    throw new DomainError("BAD_RESERVE");
  }
  assertShareSum(input.partners.map((partner) => partner.shareBp));
  const profit = input.incomeMinor - input.expenseMinor + input.lossCarryMinor;
  if (profit <= 0n) {
    return {
      profitMinor: profit,
      reserveMinor: 0n,
      distributableMinor: 0n,
      remainderMinor: 0n,
      lossCarryOutMinor: profit,
      payouts: [],
    };
  }
  const reserve = (profit * BigInt(input.reserveRateBp)) / BigInt(SHARE_TOTAL_BP);
  const distributable = profit - reserve;
  const payouts = input.partners.map((partner) => ({
    id: partner.id,
    amountMinor: (distributable * BigInt(partner.shareBp)) / BigInt(SHARE_TOTAL_BP),
  }));
  const paid = payouts.reduce((sum, payout) => sum + payout.amountMinor, 0n);
  const remainder = distributable - paid;
  return {
    profitMinor: profit,
    reserveMinor: reserve + remainder,
    distributableMinor: distributable,
    remainderMinor: remainder,
    lossCarryOutMinor: 0n,
    payouts,
  };
}

export type BallotInput = { choice: "yes" | "no" | "skip"; shareBp: number };

export function evaluateVote(input: {
  ballots: BallotInput[];
  pendingShareBp: number;
  thresholdBp: number;
  allResponded?: boolean;
}): { quorumBp: number; yesBp: number; noBp: number; status: "open" | "approved" | "rejected" } {
  const allResponded = input.allResponded ?? input.pendingShareBp <= 0;
  let quorumBp = 0;
  let yesBp = 0;
  let noBp = 0;
  for (const ballot of input.ballots) {
    if (ballot.choice === "skip") continue;
    quorumBp += ballot.shareBp;
    if (ballot.choice === "yes") yesBp += ballot.shareBp;
    else noBp += ballot.shareBp;
  }
  if (yesBp > input.thresholdBp && quorumBp >= QUORUM_BP) {
    return { quorumBp, yesBp, noBp, status: "approved" };
  }
  const cannotPass = yesBp + input.pendingShareBp <= input.thresholdBp;
  if (allResponded || cannotPass) {
    return { quorumBp, yesBp, noBp, status: "rejected" };
  }
  return { quorumBp, yesBp, noBp, status: "open" };
}

export function exitValueMinor(netAssetsMinor: bigint, shareBp: number): bigint {
  if (!Number.isInteger(shareBp) || shareBp < 0 || shareBp > SHARE_TOTAL_BP) throw new DomainError("BAD_SHARE");
  const negative = netAssetsMinor < 0n;
  const abs = negative ? -netAssetsMinor : netAssetsMinor;
  const value = (abs * BigInt(shareBp)) / BigInt(SHARE_TOTAL_BP);
  return negative ? -value : value;
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseIsoDate(value: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DomainError("BAD_DATE");
  return new Date(`${value}T00:00:00.000Z`);
}

export function todayUtc(now = new Date()): string {
  return isoDate(now);
}

export function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

export function endOfPeriod(startIso: string, kind: "month" | "quarter"): string {
  const date = parseIsoDate(startIso);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const endMonth = kind === "month" ? month : Math.floor(month / 3) * 3 + 2;
  return isoDate(new Date(Date.UTC(year, endMonth + 1, 0)));
}

export function nextPeriod(endsOn: string, kind: "month" | "quarter"): { start: string; end: string } {
  const start = addDays(endsOn, 1);
  return { start, end: endOfPeriod(start, kind) };
}

export function nextPeriodRange(endsOn: string, kind: "month" | "quarter"): { startsOn: string; endsOn: string } {
  const next = nextPeriod(endsOn, kind);
  return { startsOn: next.start, endsOn: next.end };
}

export function utcToday(now = new Date()): string {
  return todayUtc(now);
}

export function dateToUtc(value: string): Date {
  return parseIsoDate(value);
}

export function thresholdBp(subject: string): number {
  const found = SUBJECTS[subject as VoteSubject];
  if (!found) throw new DomainError("VOTE_SUBJECT");
  return found.thresholdBp;
}

export function formatUtcDate(date: Date): string {
  return isoDate(date);
}

export function addUtcDays(iso: string, days: number): string {
  return addDays(iso, days);
}

export type BallotChoice = "yes" | "no" | "skip";

export function voteKind(subject: string): "ordinary" | "material" {
  const found = SUBJECTS[subject as VoteSubject];
  if (!found) throw new DomainError("VOTE_SUBJECT");
  return found.kind;
}

export function formatShare(shareBp: number, locale: string): string {
  const negative = shareBp < 0;
  const absolute = Math.abs(shareBp);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  const decimal = locale.startsWith("en") ? "." : ",";
  return `${negative ? "-" : ""}${whole}${decimal}${fraction}%`;
}

export function launchBlockers(input: {
  status: string;
  partnerIds: string[];
  contributions: { membershipId: string; confirmed: boolean }[];
  lines: { membershipId: string; shareBp: number }[] | null;
  acceptedIds: string[];
}): string[] {
  const blockers: string[] = [];
  if (input.status !== "draft") blockers.push("NOT_DRAFT");
  if (input.partnerIds.length === 0) blockers.push("NO_PARTNERS");
  const missing = input.partnerIds.some(
    (id) => !input.contributions.some((item) => item.membershipId === id && item.confirmed),
  );
  if (missing || input.contributions.some((item) => !item.confirmed)) blockers.push("CONTRIBUTIONS_PENDING");
  if (!input.lines) {
    blockers.push("NO_SHARE_TABLE");
    return blockers;
  }
  const covered = input.partnerIds.every((id) => input.lines?.some((line) => line.membershipId === id));
  const sum = input.lines.reduce((total, line) => total + line.shareBp, 0);
  if (!covered || sum !== SHARE_TOTAL_BP) blockers.push("SHARE_SUM");
  if (input.partnerIds.some((id) => !input.acceptedIds.includes(id))) blockers.push("SHARES_NOT_ACCEPTED");
  return blockers;
}
