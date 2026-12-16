import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addDays,
  computeProfit,
  endOfPeriod,
  evaluateVote,
  exitValueMinor,
  formatMinor,
  parseMoneyToMinor,
  sharesByContribution,
} from "../src/index.ts";

test("money parses rubles and kopecks", () => {
  assert.equal(parseMoneyToMinor("250.50"), 25050n);
  assert.equal(parseMoneyToMinor("250,5"), 25050n);
  assert.equal(parseMoneyToMinor("1"), 100n);
  assert.throws(() => parseMoneyToMinor("-1"), /BAD_MONEY/);
  assert.throws(() => parseMoneyToMinor("1.234"), /BAD_MONEY/);
  assert.equal(formatMinor(25050n, "RUB", "ru"), "250,50 RUB");
  assert.equal(formatMinor(25050n, "RUB", "en"), "250.50 RUB");
});

test("shares round and the largest contribution absorbs the remainder", () => {
  const even = sharesByContribution([
    { id: "a", amountMinor: 1n },
    { id: "b", amountMinor: 1n },
    { id: "c", amountMinor: 1n },
  ]);
  assert.equal(even.reduce((sum, row) => sum + row.shareBp, 0), 10_000);
  assert.deepEqual(even.find((row) => row.id === "a")?.shareBp, 3334);
  assert.deepEqual(even.find((row) => row.id === "b")?.shareBp, 3333);

  const two = sharesByContribution([
    { id: "anna", amountMinor: 150_000_00n },
    { id: "boris", amountMinor: 100_000_00n },
  ]);
  assert.equal(two.find((row) => row.id === "anna")?.shareBp, 6000);
  assert.equal(two.find((row) => row.id === "boris")?.shareBp, 4000);
});

test("profit keeps a reserve, carries a loss, and parks the remainder in the reserve", () => {
  const loss = computeProfit({
    incomeMinor: 100n,
    expenseMinor: 250n,
    lossCarryMinor: -50n,
    reserveRateBp: 1000,
    partners: [
      { id: "a", shareBp: 5000 },
      { id: "b", shareBp: 5000 },
    ],
  });
  assert.equal(loss.profitMinor, -200n);
  assert.equal(loss.lossCarryOutMinor, -200n);
  assert.equal(loss.payouts.length, 0);

  const next = computeProfit({
    incomeMinor: 500n,
    expenseMinor: 100n,
    lossCarryMinor: loss.lossCarryOutMinor,
    reserveRateBp: 1000,
    partners: [
      { id: "a", shareBp: 6000 },
      { id: "b", shareBp: 4000 },
    ],
  });
  assert.equal(next.profitMinor, 200n);
  assert.equal(next.reserveMinor, 20n);
  assert.equal(next.payouts.find((row) => row.id === "a")?.amountMinor, 108n);
  assert.equal(next.payouts.find((row) => row.id === "b")?.amountMinor, 72n);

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
    remainder.payouts.reduce((sum, row) => sum + row.amountMinor, 0n) + remainder.remainderMinor,
    remainder.distributableMinor,
  );
});

test("a vote needs a strict majority and a quorum", () => {
  const exact = evaluateVote({
    ballots: [
      { choice: "yes", shareBp: 5000 },
      { choice: "no", shareBp: 5000 },
    ],
    pendingShareBp: 0,
    thresholdBp: 5000,
    allResponded: true,
  });
  assert.equal(exact.status, "rejected");

  const passed = evaluateVote({
    ballots: [
      { choice: "yes", shareBp: 5001 },
      { choice: "no", shareBp: 4999 },
    ],
    pendingShareBp: 0,
    thresholdBp: 5000,
    allResponded: true,
  });
  assert.equal(passed.status, "approved");

  const early = evaluateVote({
    ballots: [{ choice: "yes", shareBp: 8000 }],
    pendingShareBp: 2000,
    thresholdBp: 7500,
    allResponded: false,
  });
  assert.equal(early.status, "approved");

  const hopeless = evaluateVote({
    ballots: [{ choice: "no", shareBp: 6000 }],
    pendingShareBp: 4000,
    thresholdBp: 7500,
    allResponded: false,
  });
  assert.equal(hopeless.status, "rejected");

  const noQuorum = evaluateVote({
    ballots: [{ choice: "yes", shareBp: 2000 }],
    pendingShareBp: 0,
    thresholdBp: 1000,
    allResponded: true,
  });
  assert.equal(noQuorum.status, "rejected");
  assert.equal(noQuorum.quorumBp, 2000);
});

test("exit value follows the share of net assets", () => {
  assert.equal(exitValueMinor(250_000_00n, 4000), 100_000_00n);
  assert.equal(exitValueMinor(-1000n, 2500), -250n);
});

test("period boundaries follow calendar months and quarters", () => {
  assert.equal(endOfPeriod("2026-12-04", "month"), "2026-12-31");
  assert.equal(endOfPeriod("2026-02-02", "quarter"), "2026-03-31");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});
