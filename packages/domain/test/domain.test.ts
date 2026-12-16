import assert from "node:assert/strict";
import test from "node:test";
import {
  computeProfit,
  endOfPeriod,
  evaluateVote,
  exitValueMinor,
  formatMinor,
  launchBlockers,
  nextPeriodRange,
  parseMoneyToMinor,
  sharesByContribution,
  thresholdBp,
} from "../src/index.ts";

test("money parses rubles and kopecks", () => {
  assert.equal(parseMoneyToMinor("250.50"), 25050n);
  assert.equal(parseMoneyToMinor("250,5"), 25050n);
  assert.equal(parseMoneyToMinor("10"), 1000n);
  assert.throws(() => parseMoneyToMinor("10.999"), /BAD_MONEY/);
  assert.throws(() => parseMoneyToMinor("-1"), /BAD_MONEY/);
  assert.equal(formatMinor(25050n, "RUB", "ru"), "250,50 RUB");
  assert.equal(formatMinor(15000000n, "RUB", "ru"), "150 000,00 RUB");
  assert.equal(formatMinor(-40050n, "RUB", "en"), "-400.50 RUB");
});

test("shares follow contributions and sum to 10000", () => {
  const bakery = sharesByContribution([
    { id: "anna", amountMinor: 15000000n },
    { id: "boris", amountMinor: 10000000n },
  ]);
  assert.deepEqual(bakery, [
    { id: "anna", shareBp: 6000 },
    { id: "boris", shareBp: 4000 },
  ]);

  const tied = sharesByContribution([
    { id: "b", amountMinor: 1n },
    { id: "a", amountMinor: 1n },
    { id: "c", amountMinor: 1n },
  ]);
  assert.equal(tied.reduce((sum, row) => sum + row.shareBp, 0), 10000);
  assert.equal(tied.find((row) => row.id === "a")?.shareBp, 3334);
});

test("profit keeps reserve, carry and rounding remainder", () => {
  const profit = computeProfit({
    incomeMinor: 10000n,
    expenseMinor: 3000n,
    lossCarryMinor: 0n,
    reserveRateBp: 1000,
    partners: [
      { id: "a", shareBp: 6000 },
      { id: "b", shareBp: 4000 },
    ],
  });
  assert.equal(profit.profitMinor, 7000n);
  assert.equal(profit.reserveMinor, 700n);
  assert.equal(profit.payouts[0].amountMinor, 3780n);
  assert.equal(profit.payouts[1].amountMinor, 2520n);

  const remainder = computeProfit({
    incomeMinor: 100n,
    expenseMinor: 0n,
    lossCarryMinor: 0n,
    reserveRateBp: 0,
    partners: [
      { id: "a", shareBp: 3333 },
      { id: "b", shareBp: 3333 },
      { id: "c", shareBp: 3334 },
    ],
  });
  assert.equal(remainder.remainderMinor, 1n);
  assert.equal(remainder.reserveMinor, 1n);
  assert.equal(
    remainder.payouts.reduce((sum, payout) => sum + payout.amountMinor, 0n),
    99n,
  );

  const loss = computeProfit({
    incomeMinor: 100n,
    expenseMinor: 500n,
    lossCarryMinor: 0n,
    reserveRateBp: 1000,
    partners: [{ id: "a", shareBp: 10000 }],
  });
  assert.equal(loss.profitMinor, -400n);
  assert.equal(loss.lossCarryOutMinor, -400n);
  assert.equal(loss.payouts.length, 0);

  const recovered = computeProfit({
    incomeMinor: 1000n,
    expenseMinor: 100n,
    lossCarryMinor: -400n,
    reserveRateBp: 1000,
    partners: [{ id: "a", shareBp: 10000 }],
  });
  assert.equal(recovered.profitMinor, 500n);
  assert.equal(recovered.reserveMinor, 50n);
  assert.equal(recovered.payouts[0].amountMinor, 450n);
});

test("vote uses strict threshold and quorum", () => {
  assert.equal(thresholdBp("expense"), 5000);
  assert.equal(thresholdBp("close_business"), 7500);
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 5000 }], pendingShareBp: 5000, thresholdBp: 5000 }).status,
    "open",
  );
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 5000 }], pendingShareBp: 0, thresholdBp: 5000 }).status,
    "rejected",
  );
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 5001 }], pendingShareBp: 4999, thresholdBp: 5000 }).status,
    "approved",
  );
  assert.equal(
    evaluateVote({
      ballots: [
        { choice: "yes", shareBp: 4000 },
        { choice: "no", shareBp: 2000 },
      ],
      pendingShareBp: 0,
      thresholdBp: 5000,
    }).status,
    "rejected",
  );
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 3000 }], pendingShareBp: 2000, thresholdBp: 5000 }).status,
    "rejected",
  );
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 7500 }], pendingShareBp: 2500, thresholdBp: 7500 }).status,
    "open",
  );
  assert.equal(
    evaluateVote({ ballots: [{ choice: "yes", shareBp: 7501 }], pendingShareBp: 2499, thresholdBp: 7500 }).status,
    "approved",
  );
  const skipped = evaluateVote({
    ballots: [
      { choice: "yes", shareBp: 6000 },
      { choice: "skip", shareBp: 4000 },
    ],
    pendingShareBp: 0,
    thresholdBp: 5000,
  });
  assert.equal(skipped.status, "approved");
  assert.equal(skipped.quorumBp, 6000);
});

test("exit value and periods", () => {
  assert.equal(exitValueMinor(10000n, 2500), 2500n);
  assert.equal(endOfPeriod("2026-12-04", "month"), "2026-12-31");
  assert.equal(endOfPeriod("2026-02-02", "quarter"), "2026-03-31");
  assert.deepEqual(nextPeriodRange("2026-12-31", "month"), {
    startsOn: "2027-01-01",
    endsOn: "2027-01-31",
  });
});

test("launch waits for contributions, shares and consent", () => {
  const ready = launchBlockers({
    status: "draft",
    partnerIds: ["a", "b"],
    contributions: [
      { membershipId: "a", confirmed: true },
      { membershipId: "b", confirmed: true },
    ],
    lines: [
      { membershipId: "a", shareBp: 6000 },
      { membershipId: "b", shareBp: 4000 },
    ],
    acceptedIds: ["a", "b"],
  });
  assert.deepEqual(ready, []);
  const blocked = launchBlockers({
    status: "draft",
    partnerIds: ["a"],
    contributions: [{ membershipId: "a", confirmed: false }],
    lines: null,
    acceptedIds: [],
  });
  assert.ok(blocked.includes("CONTRIBUTIONS_PENDING"));
  assert.ok(blocked.includes("NO_SHARE_TABLE"));
});
