import type { MagiDict } from "./types.js";

export interface ReviewAggregate {
  overall: "ok" | "issues" | "critical";
  totalFindings: number;
}

/**
 * Normalises a review reply into the expected shape.
 *
 * Fail-closed rules (MAGI review #3):
 * - any finding raises the verdict to at least `issues` (a declared "ok" with
 *   high findings is contradictory and must not pass)
 * - unknown severities are treated as `high`, never silently downgraded
 * - a repaired/untrusted reply can never be reported as `ok`
 * - string findings are kept instead of dropped
 */
export function normalizeReviewResult(
  json: Record<string, unknown>,
  fallbackOverall: "ok" | "issues" | "critical" = "ok",
  trust: { repaired?: boolean; extracted?: boolean } = {},
): Record<string, unknown> {
  const rawFindings = Array.isArray(json.findings)
    ? json.findings
    : typeof json.findings === "string" && json.findings.trim()
      ? [json.findings]
      : [];
  const findings = rawFindings
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => {
      const severity = String(item.severity ?? "").toLowerCase();
      return {
        // Unknown severity is treated as high: never under-report.
        severity: ["high", "medium", "low"].includes(severity) ? severity : "high",
        title: typeof item.title === "string" && item.title.trim() ? item.title : "(無題の指摘)",
        detail: typeof item.detail === "string" ? item.detail : "",
        suggestion: typeof item.suggestion === "string" ? item.suggestion : "",
      };
    });
  // A string-only finding still counts.
  if (findings.length === 0 && typeof json.findings === "string" && json.findings.trim()) {
    findings.push({ severity: "high", title: json.findings.trim(), detail: "", suggestion: "" });
  }

  const declared = String(json.overall ?? "").toLowerCase();
  let overall: "ok" | "issues" | "critical" = ["ok", "issues", "critical"].includes(declared)
    ? (declared as "ok" | "issues" | "critical")
    : "issues";

  if (findings.length > 0 && overall === "ok") {
    overall = "issues";
  }
  if (trust.repaired || trust.extracted) {
    // Untrusted output must never read as a clean pass.
    if (overall === "ok") overall = "issues";
  }
  const hasHighOrCritical = findings.some((f) => f.severity === "high");
  if (hasHighOrCritical && overall === "ok") {
    overall = "issues";
  }
  if (findings.length === 0 && overall === "ok" && !trust.repaired && !trust.extracted) {
    overall = fallbackOverall;
  }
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
