import type { MagiDict } from "./types.js";

export interface ReviewAggregate {
  overall: "ok" | "issues" | "critical";
  totalFindings: number;
}

/**
 * Mirror of the aggregation in server.py magi_review:
 *   all_findings = [f for r in reviews for f in r["result"].get("findings", [])]
 *   critical = any(r["result"].get("overall") == "critical" for r in reviews)
 *   overall = "critical" if critical else ("issues" if all_findings else "ok")
 * A non-array `findings` contributes nothing (Python would iterate it, but
 * that only happens on malformed model output; we normalize to 0).
 */
export function aggregateReview(units: Array<{ result: MagiDict }>): ReviewAggregate {
  const allFindings: unknown[] = [];
  for (const unit of units) {
    const findings = unit.result.findings;
    if (Array.isArray(findings)) {
      allFindings.push(...findings);
    }
  }
  const critical = units.some((unit) => unit.result.overall === "critical");
  return {
    overall: critical ? "critical" : allFindings.length > 0 ? "issues" : "ok",
    totalFindings: allFindings.length,
  };
}
