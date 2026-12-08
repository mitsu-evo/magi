/**
 * Golden fixtures for the core pure functions.
 *
 * These are the expected results that were originally cross-checked against a
 * reference implementation. They now serve as the project's own regression
 * baseline: if `extractFirstJsonObject`, `loadEnvFileInto`, `vetoDecision` or
 * `aggregateReview` change behaviour, these fixtures catch it.
 *
 * The expectations were produced by running the documented semantics by hand
 * and verified case by case; no external code runs at test time.
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { extractFirstJsonObject } from "../src/core/json.js";
import { loadEnvFileInto } from "../src/core/envfile.js";
import { vetoDecision } from "../src/core/veto.js";
import { aggregateReview } from "../src/core/review.js";

const extractCases: Array<[string, string, Record<string, unknown> | null]> = [
  ["bare object", '{"plan_name": "x", "effort": "low"}', { plan_name: "x", effort: "low" }],
  ["object in prose", '前置き。\n{"analysis": "本文"}\n以上。', { analysis: "本文" }],
  ["nested object", 'x {"a": {"b": 1}} y', { a: { b: 1 } }],
  ["brace inside string", '{"a": "}"}', { a: "}" }],
  // Truncated output is now repaired rather than dropped.
  ["truncated no closing brace", '{"plan_name": "P", "summary": "切れ', { plan_name: "P" }],
  ["truncated broken json", '{"a": [1, 2', { a: [1, 2] }],
  ["trailing junk after an object", 'text { "a": 1 } } more', { a: 1 }],
  ["array is not an object", "[1, 2, 3]", null],
  ["no braces", "no braces at all", null],
  ["inverted braces", "} {", {}],
  ["empty", "", null],
  [
    "multiline",
    '答え:\n{\n  "summary": "複数行",\n  "steps": [\n    "手順1",\n    "手順2"\n  ]\n}',
    { summary: "複数行", steps: ["手順1", "手順2"] },
  ],
  ["whitespace only", "   ", null],
  [
    "japanese values",
    '{"summary": "要点「要点」", "risks": ["リスク1", "リスク2"]}',
    { summary: "要点「要点」", risks: ["リスク1", "リスク2"] },
  ],
];

describe("extractFirstJsonObject golden cases", () => {
  for (const [name, text, expected] of extractCases) {
    it(name, () => {
      expect(extractFirstJsonObject(text)).toEqual(expected);
    });
  }
});

const envCases: Array<[string, string, boolean, Record<string, string>]> = [
  ["basic", "A=1\nB = two\n", false, { A: "1", B: "two" }],
  ["comments and no-equals", "\n# comment\nNOEQUALS\nA=1\n", false, { A: "1" }],
  ["quotes", "A=\"x\"\nB='y'\nC=\"z'\nD=\"multi'\"\n", false, { A: "x", B: "y", C: "z", D: "multi" }],
  ["placeholders", "A=<your-key>\nB=ok\nA<B=1\nC=2\n", false, { B: "ok", C: "2" }],
  ["duplicate keys (first wins)", "A=1\nA=2\n", false, { A: "1" }],
  ["crlf bom", "A=1\r\nB=2\r\n", true, { A: "1", B: "2" }],
  ["empty value skipped", "A=\nB=1\n", false, { B: "1" }],
  ["spaces around", "   A   =   spaced value   \n", false, { A: "spaced value" }],
  ["quoted with spaces", 'A="  padded  "\n', false, { A: "  padded  " }],
  ["equals in value", "URL=https://x.test/v1?a=b\n", false, { URL: "https://x.test/v1?a=b" }],
  ["japanese", "X=日本語の値\nY=コメント#付き\n", false, { X: "日本語の値", Y: "コメント#付き" }],
  ["hash inside value", "KEY=val#ue\n", false, { KEY: "val#ue" }],
];

describe("loadEnvFileInto golden cases", () => {
  for (const [name, content, bom, expected] of envCases) {
    it(name, () => {
      const file = path.join(os.tmpdir(), `magi-golden-${Math.random().toString(36).slice(2)}.env`);
      const body = bom ? "\uFEFF" + content : content;
      fs.writeFileSync(file, body, "utf-8");
      try {
        const env: Record<string, string> = {};
        loadEnvFileInto(env, file);
        expect(env).toEqual(expected);
      } finally {
        fs.unlinkSync(file);
      }
    });
  }

  it("missing file leaves the environment untouched", () => {
    const env: Record<string, string> = { KEEP: "1" };
    loadEnvFileInto(env, "Z:/definitely/missing/.env.local");
    expect(env).toEqual({ KEEP: "1" });
  });
});

const votes = (m: string, b: string, c: string) => ({
  MELCHIOR: { vote: m as never, reason: "" },
  BALTHASAR: { vote: b as never, reason: "" },
  CASPER: { vote: c as never, reason: "" },
});

describe("vetoDecision golden cases", () => {
  it("BALTHASAR REJECT vetoes regardless of the other two", () => {
    expect(vetoDecision(votes("APPROVE", "REJECT", "APPROVE"))).toBe("REJECT (BALTHASAR veto)");
  });
  it("two approvals pass", () => {
    expect(vetoDecision(votes("APPROVE", "APPROVE", "ABSTAIN"))).toBe("APPROVE");
  });
  it("two rejections block", () => {
    expect(vetoDecision(votes("REJECT", "ABSTAIN", "REJECT"))).toBe("REJECT");
  });
  it("a split vote is a deadlock", () => {
    expect(vetoDecision(votes("APPROVE", "ABSTAIN", "REJECT"))).toBe("DEADLOCK");
  });
  it("all abstain is a deadlock", () => {
    expect(vetoDecision(votes("ABSTAIN", "ABSTAIN", "ABSTAIN"))).toBe("DEADLOCK");
  });
  it("unanimous approval passes", () => {
    expect(vetoDecision(votes("APPROVE", "APPROVE", "APPROVE"))).toBe("APPROVE");
  });
});

describe("aggregateReview golden cases", () => {
  it("no findings is ok", () => {
    expect(
      aggregateReview([{ result: {} }, { result: {} }, { result: {} }]),
    ).toEqual({ overall: "ok", totalFindings: 0 });
  });
  it("findings raise the verdict to issues", () => {
    expect(
      aggregateReview([
        { result: { findings: [{}], overall: "issues" } },
        { result: {} },
        { result: {} },
      ]),
    ).toEqual({ overall: "issues", totalFindings: 1 });
  });
  it("critical dominates even with zero findings", () => {
    expect(
      aggregateReview([
        { result: { findings: [], overall: "critical" } },
        { result: {} },
        { result: {} },
      ]),
    ).toEqual({ overall: "critical", totalFindings: 0 });
  });
  it("non-array findings contribute nothing", () => {
    expect(
      aggregateReview([{ result: { findings: "oops" } }, { result: {} }, { result: {} }]),
    ).toEqual({ overall: "ok", totalFindings: 0 });
  });
});
