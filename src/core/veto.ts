import type { UnitId } from "./types.js";

export type VoteValue = "APPROVE" | "REJECT" | "ABSTAIN";

export interface UnitVote {
  vote: VoteValue;
  reason: string;
}

export type Votes = Record<UnitId, UnitVote>;

export const VOTE_VALUES: readonly VoteValue[] = ["APPROVE", "REJECT", "ABSTAIN"];

/**
 * Mirror of the vote normalization in server.py magi_veto:
 *   parsed = _extract_json(text) or {}
 *   vote = parsed.get("vote") if parsed.get("vote") in (APPROVE/REJECT/ABSTAIN) else "ABSTAIN"
 *   reason = parsed.get("reason", "")
 */
export function normalizeVoteResult(parsed: Record<string, unknown> | null): UnitVote {
  const raw = parsed?.vote;
  const vote: VoteValue =
    typeof raw === "string" && (VOTE_VALUES as readonly string[]).includes(raw)
      ? (raw as VoteValue)
      : "ABSTAIN";
  const reason = parsed && typeof parsed.reason === "string" ? parsed.reason : "";
  return { vote, reason };
}

/**
 * Mirror of the majority decision in server.py magi_veto:
 * - BALTHASAR's REJECT is a single-vote veto
 * - otherwise 2+ APPROVE / 2+ REJECT wins; ABSTAIN counts as neither
 */
export function vetoDecision(votes: Votes): string {
  if (votes.BALTHASAR.vote === "REJECT") {
    return "REJECT (BALTHASAR veto)";
  }
  const counts: Record<"APPROVE" | "REJECT", number> = { APPROVE: 0, REJECT: 0 };
  for (const vote of Object.values(votes)) {
    if (vote.vote === "APPROVE" || vote.vote === "REJECT") {
      counts[vote.vote] += 1;
    }
  }
  if (counts.APPROVE >= 2) {
    return "APPROVE";
  }
  if (counts.REJECT >= 2) {
    return "REJECT";
  }
  return "DEADLOCK";
}
