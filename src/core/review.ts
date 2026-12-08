import type { MagiDict } from "./types.js";

export interface ReviewAggregate {
  overall: "ok" | "issues" | "critical";
  totalFindings: number;
}

/**
 * Normalises a review reply into the expected shape so a model that omits a
 * field still contributes its findings (instead of showing as undefined).
 */
export function normalizeReviewResult(
  json: Record<string, unknown>,
  fallbackOverall: "ok" | "issues" | "critical" = "ok",
): Record<string, unknown> {
  const rawFindings = Array.isArray(json.findings)
    ? json.findings
    : typeof json.findings === "string"
      ? [json.findings]
      : [];
  const findings = rawFindings
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      severity: ["high", "medium", "low"].includes(String(item.severity))
        ? String(item.severity)
        : "medium",
      title: typeof item.title === "string" && item.title.trim() ? item.title : "(無題の指摘)",
      detail: typeof item.detail === "string" ? item.detail : "",
      suggestion: typeof item.suggestion === "string" ? item.suggestion : "",
    }));
  const declared = String(json.overall ?? "");
  const overall = ["ok", "issues", "critical"].includes(declared)
    ? declared
    : findings.length > 0
      ? "issues"
      : fallbackOverall;
  return { ...json, findings, overall };
}
/**
 * Aggregates per-unit reviews: any `critical` dominates, otherwise any
 * finding yields `issues`, otherwise `ok`. Non-array findings are ignored.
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
