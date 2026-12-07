import { describe, expect, it } from "vitest";
import { extractFirstJsonObject } from "../src/core/json.js";

describe("extractFirstJsonObject (parity with server.py _extract_json)", () => {
  it("parses a bare JSON object", () => {
    expect(extractFirstJsonObject('{"plan_name": "x", "effort": "low"}')).toEqual({
      plan_name: "x",
      effort: "low",
    });
  });

  it("parses an object embedded in prose", () => {
    const text = '前置きです。\n{"analysis": "本文"}\n以上。';
    expect(extractFirstJsonObject(text)).toEqual({ analysis: "本文" });
  });

  it("greedily takes first { to last } (nested object)", () => {
    const text = 'x {"a": {"b": 1}} y';
    expect(extractFirstJsonObject(text)).toEqual({ a: { b: 1 } });
  });

  it("keeps braces inside strings", () => {
    expect(extractFirstJsonObject('{"a": "}"}')).toEqual({ a: "}" });
  });

  it("returns null for truncated JSON (no closing brace)", () => {
    expect(extractFirstJsonObject('{"plan_name": "Core-First", "summary": "切れ')).toBeNull();
  });

  it("returns null when parsing fails even if braces exist", () => {
    expect(extractFirstJsonObject('text { "a": 1 } } more')).toBeNull();
  });

  it("returns null for arrays (Python requires a dict)", () => {
    expect(extractFirstJsonObject("[1, 2, 3]")).toBeNull();
  });

  it("returns null for scalar strings with braces-like text", () => {
    expect(extractFirstJsonObject("no braces at all")).toBeNull();
    expect(extractFirstJsonObject("} {")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(extractFirstJsonObject("")).toBeNull();
  });

  it("accepts multi-line JSON objects (DOTALL)", () => {
    const text = '答え:\n{\n  "summary": "複数行",\n  "steps": [\n    "手順1",\n    "手順2"\n  ]\n}';
    expect(extractFirstJsonObject(text)).toEqual({ summary: "複数行", steps: ["手順1", "手順2"] });
  });
});
