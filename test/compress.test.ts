import { describe, expect, it } from "vitest";
import { compressSubject, DEFAULT_SUBJECT_BUDGET } from "../src/core/compress.js";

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
`;

describe("compressSubject", () => {
  it("returns small input unchanged (no allocation, no footnote)", () => {
    const small = "# tiny\nconst a = 1;\n";
    expect(compressSubject(small)).toBe(small);
  });

  it("fits oversized input within the budget", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out.length).toBeLessThan(2000 + 600); // budget + footnote
    expect(out).toContain("自動圧縮");
  });

  it("keeps headings and security-relevant code", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).toContain("# File A");
    expect(out).toContain("authorization");
    expect(out).toContain("throw new Error");
  });

  it("drops comment-only filler lines", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).not.toContain("filler comment 12");
  });

  it("keeps risk-carrying comments", () => {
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

  it("marks elided regions explicitly", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).toMatch(/… \d+行省略（自動圧縮）…/);
  });

  it("admits that code lines were dropped", () => {
    const code = Array.from({ length: 500 }, (_, i) => `const value${i} = compute(${i});`).join("\n");
    const out = compressSubject(code, { maxChars: 1200 });
    expect(out).toMatch(/密度の低いコード行 \d+ 行も省略/);
  });

  it("caps a single minified line instead of bypassing the budget", () => {
    const minified = "const a=1;".repeat(20_000); // 200 KB, one line
    const out = compressSubject(minified, { maxChars: 2000 });
    expect(out.length).toBeLessThan(4000);
    expect(out).toContain("切り詰め");
  });

  it("handles CRLF input", () => {
    const crlf = sample.replace(/\n/g, "\r\n");
    const out = compressSubject(crlf, { maxChars: 2000 });
    expect(out).not.toContain("\r");
    expect(out).toContain("# File A");
  });

  it("returns an empty-ish result for whitespace-only oversized input", () => {
    const spaces = "   \n".repeat(100_000);
    const out = compressSubject(spaces, { maxChars: 100 });
    expect(out.length).toBeLessThan(500);
  });

  it("default budget is 45k characters", () => {
    expect(DEFAULT_SUBJECT_BUDGET).toBe(45_000);
    const big = "const x = 1;\n".repeat(10_000); // 130 KB
    const out = compressSubject(big);
    expect(out.length).toBeLessThan(DEFAULT_SUBJECT_BUDGET + 600);
  });

  it("is deterministic (same input, same output)", () => {
    expect(compressSubject(sample, { maxChars: 2000 })).toBe(
      compressSubject(sample, { maxChars: 2000 }),
    );
  });
});
