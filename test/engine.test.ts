import { afterEach, describe, expect, it, vi } from "vitest";
import { magiConsult, magiPlan } from "../src/core/engine.js";
import { loadUnitConfig } from "../src/core/config.js";
import { UNITS } from "../src/core/types.js";
import { chatResponse, fakeConfigs, stubFetch } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("magiPlan", () => {
  it("calls 3 units in parallel and assembles plans A/B/C from JSON replies", async () => {
    const { calls } = stubFetch(() =>
      chatResponse({ plan_name: "P", summary: "要約", steps: ["s1"], effort: "low" }),
    );
    const result = await magiPlan(fakeConfigs(), "目標テスト", "文脈");

    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.url).sort()).toEqual([
      "https://opencode.ai/inference/go/v1/chat/completions",
      "https://opencode.ai/inference/openai/v1/chat/completions",
      "https://opencode.ai/inference/openai/v1/chat/completions",
    ]);
    expect(result.mode).toBe("plan");
    expect(result.plans.map((p) => p.plan)).toEqual(["A", "B", "C"]);
    expect(result.plans.map((p) => p.unit)).toEqual([...UNITS]);
    for (const plan of result.plans) {
      expect(plan.plan_name).toBe("P");
      expect(plan.summary).toBe("要約");
      expect(plan.steps).toEqual(["s1"]);
    }
    // JSON-only request payload, per-unit maxTokens, auth + MAGI headers
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.model).toBe("test-model");
    expect(body.max_tokens).toBe(1600);
    expect(body.messages).toHaveLength(2);
    // session headers go to opencode.ai endpoints (all three units here)
    const headers0 = calls[0]!.init.headers as Record<string, string>; // MELCHIOR
    expect(headers0.Authorization).toBe("Bearer test-key");
    expect(headers0["User-Agent"]).toBe("MAGI-MCP/1.0");
    const headers1 = calls[1]!.init.headers as Record<string, string>; // BALTHASAR
    expect(headers1["User-Agent"]).toBe("MAGI-MCP/1.0");
    expect(headers1["x-opencode-session"]).toMatch(/^magi-core-/);
    const headers2 = calls[2]!.init.headers as Record<string, string>; // CASPER
    expect(headers2["User-Agent"]).toBe("MAGI-MCP/1.0");
    expect(calls[0]!.init.signal).toBeDefined();
  });

  it("normalizes a failing unit without dropping the others", async () => {
    stubFetch((_call, index) => {
      if (index === 1) {
        return new Response("boom", { status: 500 });
      }
      return chatResponse({ summary: "ok" });
    });
    const result = await magiPlan(fakeConfigs(), "目標");
    expect(result.plans[1]!.plan).toBe("B");
    expect(result.plans[1]!.unit).toBe("BALTHASAR");
    expect(String(result.plans[1]!.error)).toContain("HTTP 500");
    expect(result.plans[0]!.summary).toBe("ok");
    expect(result.plans[2]!.summary).toBe("ok");
  });

  it("falls back to raw text when the reply is not JSON", async () => {
    stubFetch(() => chatResponse("素の文章です"));
    const result = await magiPlan(fakeConfigs(), "目標");
    for (const plan of result.plans) {
      expect(plan.summary).toBe("素の文章です");
    }
  });
});

describe("magiConsult", () => {
  it("runs 3 units, then a CASPER synthesis call including the unit payloads", async () => {
    const { calls } = stubFetch((_call, index) => {
      if (index < 3) {
        return chatResponse({ analysis: `分析${index}`, concerns: ["c"], recommendation: "r" });
      }
      return chatResponse({ summary: "統合結論", agreed: ["a"], disagreed: [], recommendation: "推奨" });
    });
    const result = await magiConsult(fakeConfigs(), "相談テスト", "補足");

    expect(calls).toHaveLength(4);
    expect(result.mode).toBe("consult");
    expect(result.synthesis).toEqual({
      summary: "統合結論",
      agreed: ["a"],
      disagreed: [],
      recommendation: "推奨",
    });
    expect(result.units.map((u) => u.unit)).toEqual([...UNITS]);
    expect(result.units[0]!.result).toEqual({ analysis: "分析0", concerns: ["c"], recommendation: "r" });

    // synthesis call reuses the CASPER config and includes the unit analyses
    const synthBody = JSON.parse(String(calls[3]!.init.body));
    expect(synthBody.messages[0].content).toContain("畳む");
    expect(synthBody.messages[1].content).toContain("## 3ユニットの分析");
    expect(synthBody.messages[1].content).toContain("分析0");
  });

  it("keeps the synthesis failure isolated from unit results", async () => {
    stubFetch((_call, index) => {
      if (index === 3) {
        return new Response("synthesis down", { status: 503 });
      }
      return chatResponse({ analysis: "a" });
    });
    const result = await magiConsult(fakeConfigs(), "相談");
    expect(result.units.every((u) => u.result.analysis === "a")).toBe(true);
    expect(String(result.synthesis.summary)).toContain("統合に失敗");
  });
});

describe("loadUnitConfig", () => {
  it("throws with the server.py message when the API key is missing", () => {
    expect(() =>
      loadUnitConfig("MELCHIOR", { env: {}, envFile: "Z:/missing/.env.local" }),
    ).toThrowError(/MELCHIOR: API key is not configured/);
  });

  it("prefers env vars over the env file, with per-unit maxTokens", () => {
    const config = loadUnitConfig("BALTHASAR", {
      env: { BALTHASAR_API_KEY: "k", BALTHASAR_MAX_TOKENS: "9000" },
      envFile: "Z:/missing/.env.local",
      maxTokens: { BALTHASAR: 12000 },
    });
    expect(config.apiKey).toBe("k");
    // model is hy4-flash (a reasoning model), so the 12000 request is raised
    // to the 128 K floor for reasoning models.
    expect(config.maxTokens).toBe(131072);
    expect(config.baseUrl).toBe("https://opencode.ai/inference/go/v1");
  });
});
