export function ledgerStatus(
  voteId: string | null,
  decision: { result: string } | null,
): "posted" | "pending_vote" | "rejected" {
  if (!voteId) return "posted";
  if (!decision) return "pending_vote";
  return decision.result === "approved" ? "posted" : "rejected";
}
