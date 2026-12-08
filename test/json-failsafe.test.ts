import { describe, expect, it } from "vitest";
import { parseModelJson } from "../src/core/json.js";
import { normalizeReviewResult } from "../src/core/review.js";

/**
 * Regression tests for the fail-open paths reported by MAGI review #3:
 * truncated or nested JSON must never look like a clean "ok".
 */

describe("JSON extraction must be fail-closed", () => {
  it("does not accept a nested object as the main result", () => {
    // A finding object must never be mistaken for the envelope.
    const text = '{"findings":[{"severity":"high","title":"x"}],"overall":"critical"';
    const parsed = parseModelJson(text);
    // Either we recover the envelope (with findings) or we refuse entirely.
    if (parsed) {
      expect(parsed.value).toHaveProperty("findings");
      expect(parsed.repaired).toBe(true);
    }
  });

  it("never returns a bare finding object for a truncated envelope", () => {
    const text = '{"findings":[{"title":"x"}],"overall":"ok"'; // missing final }
    const parsed = parseModelJson(text);
    if (parsed) {
      expect(parsed.value).not.toEqual({ title: "x" });
    }
  });

  it("marks recovered output as repaired so callers can distrust it", () => {
    const truncated = '{"overall":"ok","findings":[{"severity":"high","title":"SQLi';
    const parsed = parseModelJson(truncated);
    expect(parsed).not.toBeNull();
    expect(parsed?.repaired).toBe(true);
  });

  it("keeps a complete envelope unrepaired", () => {
    const parsed = parseModelJson('{"findings":[],"overall":"ok"}');
    expect(parsed?.repaired).toBe(false);
  });
});

describe("review normalisation must not downgrade severity", () => {
  it("raises overall to at least issues when findings exist", () => {
    const result = normalizeReviewResult({ findings: [{ severity: "high", title: "t" }], overall: "ok" });
    expect(result.overall).not.toBe("ok");
  });

  it("treats an unknown severity as high (never silently medium)", () => {
    const result = normalizeReviewResult({ findings: [{ severity: "catastrophic", title: "t" }] });
    const findings = result.findings as Array<{ severity: string }>;
    expect(findings[0]!.severity).toBe("high");
  });

  it("accepts a string finding instead of dropping it", () => {
    const result = normalizeReviewResult({ findings: "a plain string finding" });
    const findings = result.findings as Array<{ title: string }>;
    expect(findings).toHaveLength(1);
    expect(findings[0]!.title).toBe("a plain string finding");
  });

  it("forces issues when the reply was repaired", () => {
    const result = normalizeReviewResult({ findings: [], overall: "ok" }, "ok", { repaired: true });
    expect(result.overall).toBe("issues");
  });
});
