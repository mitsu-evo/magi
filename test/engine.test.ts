import { afterEach, describe, expect, it, vi } from "vitest";
import { magiConsult, magiPlan } from "../src/core/engine.js";
import { loadUnitConfig } from "../src/core/config.js";
import type { UnitConfig, UnitId } from "../src/core/types.js";
import { UNITS } from "../src/core/types.js";

const fakeConfig: UnitConfig = {
  baseUrl: "https://unit.test/v1",
  apiKey: "test-key",
  model: "test-model",
  maxTokens: 1600,
};

function fakeConfigs(): Record<UnitId, UnitConfig> {
  return {
    MELCHIOR: { ...fakeConfig },
    BALTHASAR: { ...fakeConfig },
    CASPER: { ...fakeConfig },
  };
}

type FetchCall = { url: string; init: RequestInit };

function stubFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
    const call: FetchCall = { url: String(_url), init: init ?? {} };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

function chatResponse(content: unknown, finishReason = "stop"): Response {
  const contentText = typeof content === "string" ? content : JSON.stringify(content);
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: contentText }, finish_reason: finishReason }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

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
    expect(new Set(calls.map((c) => c.url))).toEqual(
      new Set(Array.from({ length: 3 }).fill("https://unit.test/v1/chat/completions")),
    );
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
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-key");
    expect(headers["User-Agent"]).toBe("MAGI-MCP/1.0");
    expect(headers["x-opencode-session"]).toMatch(/^magi-core-/);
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
    expect(synthBody.messages[0].content).toContain("統合する");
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
    expect(config.maxTokens).toBe(12000);
    expect(config.baseUrl).toBe("https://opencode.ai/inference/go/v1");
  });
});
