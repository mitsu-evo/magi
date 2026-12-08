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

  it("marks elided regions so nothing looks silently truncated", () => {
    const out = compressSubject(sample, { maxChars: 2000 });
    expect(out).toMatch(/… \d+行省略（自動圧縮）…/);
  });
});
