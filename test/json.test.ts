import { describe, expect, it } from "vitest";
import { extractFirstJsonObject, parseModelJson } from "../src/core/json.js";

describe("parseModelJson", () => {
  it("parses a bare object", () => {
    const result = parseModelJson('{"a":1}');
    expect(result?.value).toEqual({ a: 1 });
    expect(result?.repaired).toBe(false);
  });

  it("parses fenced JSON blocks", () => {
    const result = parseModelJson('結果です:\n```json\n{"analysis":"本文"}\n```\n以上。');
    expect(result?.value).toEqual({ analysis: "本文" });
    expect(result?.repaired).toBe(false);
  });

  it("picks the JSON object out of surrounding prose", () => {
    const result = parseModelJson('前置きです。\n{"analysis": "本文"}\n後書き。');
    expect(result?.value).toEqual({ analysis: "本文" });
  });

  it("handles nested objects and braces inside strings", () => {
    expect(parseModelJson('x {"a": {"b": 1}} y')?.value).toEqual({ a: { b: 1 } });
    expect(parseModelJson('{"a": "}"}')?.value).toEqual({ a: "}" });
    expect(parseModelJson('{"a": "say \\"hi\\""}')?.value).toEqual({ a: 'say "hi"' });
  });

  it("takes the first complete top-level object (never a later restatement)", () => {
    // Deliberately NOT the last candidate: picking a later object could
    // promote a nested finding into the envelope (fail-open, review #3).
    const text = '{"draft":true}\n最終回答:\n{"findings":[],"overall":"ok"}';
    const parsed = parseModelJson(text);
    expect(parsed?.value).toEqual({ draft: true });
    expect(parsed?.extracted).toBe(true);
  });

  it("does not treat a nested object as the envelope", () => {
    const text = '{"findings":[{"severity":"high"}],"overall":"critical"';
    const parsed = parseModelJson(text);
    // The envelope is recovered (repaired) or refused — never the inner node.
    if (parsed) {
      expect(parsed.value).not.toEqual({ severity: "high" });
    }
  });

  it("repairs a truncated object and flags it", () => {
    const result = parseModelJson('{"plan_name": "P", "summary": "途中で切れた')
    expect(result).not.toBeNull();
    expect(result?.repaired).toBe(true);
    expect(result?.value).toEqual({ plan_name: "P" });
  });

  it("repairs a truncated nested array", () => {
    const result = parseModelJson('{"findings":[{"severity":"high","title":"t"');
    expect(result).not.toBeNull();
    expect(Array.isArray(result?.value.findings)).toBe(true);
    expect((result?.value.findings as unknown[]).length).toBe(1);
  });

  it("returns null for arrays and scalars", () => {
    expect(parseModelJson("[1,2,3]")).toBeNull();
    expect(parseModelJson('"just a string"')).toBeNull();
    expect(parseModelJson("42")).toBeNull();
  });

  it("returns null for empty or non-JSON text", () => {
    expect(parseModelJson("")).toBeNull();
    expect(parseModelJson("   ")).toBeNull();
    expect(parseModelJson("素の文章です")).toBeNull();
  });
});

describe("extractFirstJsonObject (compatibility wrapper)", () => {
  it("returns the object or null", () => {
    expect(extractFirstJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(extractFirstJsonObject("no json")).toBeNull();
  });

  it("still returns repaired objects for truncated output", () => {
    expect(extractFirstJsonObject('{"a":1,"b":"cut')).toEqual({ a: 1 });
  });
});
