import type { Prisma } from "@prisma/client";
import { ledgerStatus } from "./ledgerFlow.js";
import type { Db } from "./mail.js";

type Entry = Prisma.LedgerEntryGetPayload<{ include: { vote: { include: { decision: true } } } }>;

export async function netAssets(db: Db, businessId: string): Promise<{ amountMinor: bigint; provisional: boolean }> {
  const last = await db.reportingPeriod.findFirst({
    where: { businessId, status: "confirmed" },
    orderBy: { endsOn: "desc" },
  });
  const entries = (await db.ledgerEntry.findMany({
    where: { businessId },
    include: { vote: { include: { decision: true } } },
  })) as Entry[];
  let income = 0n;
  let expense = 0n;
  for (const entry of entries) {
    if (ledgerStatus(entry) !== "posted") continue;
    if (last && entry.occurredOn > last.endsOn) continue;
    if (entry.type === "income") income += entry.amountMinor;
    else expense += entry.amountMinor;
  }
  const payouts = last
    ? await db.payout.findMany({ where: { periodId: last.id, NOT: { status: "confirmed" } } })
    : [];
  const exits = await db.exitSettlement.findMany({
    where: { businessId, NOT: { status: "confirmed" } },
  });
  const obligations = [...payouts, ...exits].reduce((sum, row) => sum + row.amountMinor, 0n);
  return { amountMinor: income - expense - obligations, provisional: !last };
}
