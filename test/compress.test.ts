import { describe, expect, it } from "vitest";
import { compressSubject, DEFAULT_SUBJECT_BUDGET } from "../src/core/compress.js";

const markerEof = "EOF_MARKER_SHOULD_SURVIVE";

const sample = `# File A
// header comment to drop
import { a } from "b";

export async function handler(req, res) {
  const token = req.headers.authorization;
  if (!token) {
    throw new Error("missing token");
  }
  await doWork(token);
}
${Array.from({ length: 400 }, (_, i) => `// filler comment ${i}`).join("\n")}
${Array.from({ length: 400 }, (_, i) => `const filler${i} = ${i};`).join("\n")}
${markerEof}
`;

describe("compressSubject", () => {
  it("returns small input unchanged", () => {
    const small = "# tiny\nconst a = 1;\n";
    expect(compressSubject(small)).toBe(small);
  });

  it("fits oversized input within the budget (plus the notice)", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out.length).toBeLessThan(DEFAULT_SUBJECT_BUDGET + 500);
    expect(out).toContain("自動圧縮");
    expect(out.length).toBeLessThan(sample.length);
  });

  it("keeps structural headings and security-relevant code", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).toContain("# File A");
    expect(out).toContain("authorization");
    expect(out).toContain("throw new Error");
  });

  it("drops comment-only lines", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).not.toContain("filler comment 12");
  });

  it("keeps risk-carrying comments (review #3: compression must not hide danger)", () => {
    const risky = [
      "# Service",
      "// SECURITY: never trust this header",
      "// TODO: remove the bypass below",
      ...Array.from({ length: 500 }, (_, i) => `const filler${i} = ${i};`),
    ].join("\n");
    const out = compressSubject(risky, { maxChars: 1500 });
    expect(out).toContain("SECURITY: never trust this header");
    expect(out).toContain("TODO: remove the bypass");
  });

  it("does not claim only comments were removed", () => {
    const code = Array.from({ length: 500 }, (_, i) => `const value${i} = compute(${i});`).join("\n");
    const out = compressSubject(code, { maxChars: 1200 });
    // Code lines get dropped, so the footer must admit it.
    expect(out).toMatch(/密度の低いコード行 \d+ 行も省略/);
  });
});
