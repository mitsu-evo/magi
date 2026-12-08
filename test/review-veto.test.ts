import { afterEach, describe, expect, it, vi } from "vitest";
import { magiReview, magiVeto } from "../src/core/engine.js";
import { clampMaxTokens, loadUnitConfig, MODEL_MAX_TOKENS, ABSOLUTE_MAX_TOKENS, REASONING_MIN_MAX_TOKENS } from "../src/core/config.js";
import { normalizeVoteResult, vetoDecision } from "../src/core/veto.js";
import { aggregateReview } from "../src/core/review.js";
import { UNITS } from "../src/core/types.js";
import { chatResponse, fakeConfigs, stubFetch } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("vetoDecision (pure)", () => {
  it("gives BALTHASAR's REJECT a single-vote veto", () => {
    expect(
      vetoDecision({
        MELCHIOR: { vote: "APPROVE", reason: "ok" },
        BALTHASAR: { vote: "REJECT", reason: "危険" },
        CASPER: { vote: "APPROVE", reason: "ok" },
      }),
    ).toBe("REJECT (BALTHASAR veto)");
  });

  it("requires 2+ of the same non-ABSTAIN vote", () => {
    expect(
      vetoDecision({
        MELCHIOR: { vote: "APPROVE", reason: "" },
        BALTHASAR: { vote: "APPROVE", reason: "" },
        CASPER: { vote: "ABSTAIN", reason: "" },
      }),
    ).toBe("APPROVE");
    expect(
      vetoDecision({
        MELCHIOR: { vote: "REJECT", reason: "" },
        BALTHASAR: { vote: "ABSTAIN", reason: "" },
        CASPER: { vote: "REJECT", reason: "" },
      }),
    ).toBe("REJECT");
  });

  it("returns DEADLOCK on split or all-ABSTAIN", () => {
    const deadlock = {
      MELCHIOR: { vote: "APPROVE", reason: "" },
      BALTHASAR: { vote: "ABSTAIN", reason: "" },
      CASPER: { vote: "REJECT", reason: "" },
    } as const;
    expect(vetoDecision({ ...deadlock })).toBe("DEADLOCK");
    const allAbstain = {
      MELCHIOR: { vote: "ABSTAIN", reason: "" },
      BALTHASAR: { vote: "ABSTAIN", reason: "" },
      CASPER: { vote: "ABSTAIN", reason: "" },
    } as const;
    expect(vetoDecision({ ...allAbstain })).toBe("DEADLOCK");
  });
});

describe("normalizeVoteResult (pure)", () => {
  it("keeps valid votes and defaults unknown/missing ones to ABSTAIN", () => {
    expect(normalizeVoteResult({ vote: "APPROVE", reason: "r" })).toEqual({ vote: "APPROVE", reason: "r" });
    expect(normalizeVoteResult({ vote: "MAYBE", reason: "x" })).toEqual({ vote: "ABSTAIN", reason: "x" });
    expect(normalizeVoteResult(null)).toEqual({ vote: "ABSTAIN", reason: "" });
    expect(normalizeVoteResult({})).toEqual({ vote: "ABSTAIN", reason: "" });
  });
});

describe("aggregateReview (pure)", () => {
  it("aggregates findings and overall across units", () => {
    expect(
      aggregateReview([
        { result: { findings: [{}], overall: "critical" } },
        { result: { findings: [{}, {}], overall: "issues" } },
        { result: {} },
      ]),
    ).toEqual({ overall: "critical", totalFindings: 3 });
    expect(
      aggregateReview([
        { result: { findings: [{}], overall: "issues" } },
        { result: {} },
        { result: {} },
      ]),
    ).toEqual({ overall: "issues", totalFindings: 1 });
    expect(aggregateReview([{ result: {} }, { result: {} }, { result: {} }])).toEqual({
      overall: "ok",
      totalFindings: 0,
    });
  });
});

describe("magiVeto", () => {
  it("parses 3 unit votes and applies the majority/veto rules", async () => {
    const { calls } = stubFetch((_call, index) =>
      chatResponse([
        { vote: "APPROVE", reason: "可逆" },
        { vote: "REJECT", reason: "不可逆" },
        { vote: "APPROVE", reason: "ok" },
      ][index]),
    );
    const result = await magiVeto(fakeConfigs(), "dist/ を削除", "git管理外");
    expect(calls).toHaveLength(3);
    expect(result.mode).toBe("veto");
    expect(result.verdict).toBe("REJECT (BALTHASAR veto)");
    expect(Object.keys(result.votes)).toEqual([...UNITS]);
    expect(result.votes.MELCHIOR).toEqual({ vote: "APPROVE", reason: "可逆" });
    expect(result.votes.BALTHASAR).toEqual({ vote: "REJECT", reason: "不可逆" });
  });

  it("treats a failing unit as ABSTAIN without dropping the vote", async () => {
    stubFetch((_call, index) => (index === 2 ? new Response("down", { status: 503 }) : chatResponse({ vote: "APPROVE" })));
    const result = await magiVeto(fakeConfigs(), "操作");
    expect(result.votes.CASPER.vote).toBe("ABSTAIN");
    expect(String(result.votes.CASPER.reason)).toContain("呼び出しに失敗");
    expect(result.verdict).toBe("APPROVE"); // MELCHIOR + BALTHASAR approved
  });

  it("treats invalid vote strings per fail-safe rules (BALTHASAR rejects, others abstain)", async () => {
    stubFetch(() => chatResponse({ vote: "WHATEVER", reason: "x" }));
    const result = await magiVeto(fakeConfigs(), "操作");
    expect(result.votes.MELCHIOR).toEqual({ vote: "ABSTAIN", reason: "(応答を解析できず)" });
    expect(result.votes.BALTHASAR.vote).toBe("REJECT");
    expect(result.verdict).toBe("REJECT (BALTHASAR veto)");
  });
});

describe("magiVeto fail-safe (MAGI review finding #1)", () => {
  it("rejects when BALTHASAR's call fails, even with 2 approvals", async () => {
    stubFetch((_call, index) => {
      if (index === 1) {
        return new Response("balthasar down", { status: 503 });
      }
      return chatResponse({ vote: "APPROVE", reason: "ok" });
    });
    const result = await magiVeto(fakeConfigs(), "破壊的操作");
    expect(result.verdict).toBe("REJECT (BALTHASAR veto)");
    expect(result.votes.BALTHASAR.vote).toBe("REJECT");
    expect(result.votes.BALTHASAR.reason).toContain("fail-safe否決");
    // other units' failures stay ABSTAIN (not fail-safe)
    expect(result.votes.MELCHIOR.vote).toBe("APPROVE");
  });

  it("rejects when BALTHASAR replies with unparseable text", async () => {
    // Route by endpoint: BALTHASAR's Go endpoint always answers in prose
    // (both the first attempt and the JSON-only retry).
    stubFetch((call) => {
      if (String(call.url).includes("/inference/go/")) {
        return chatResponse("素の文章で、解析不能");
      }
      return chatResponse({ vote: "APPROVE", reason: "ok" });
    });
    const result = await magiVeto(fakeConfigs(), "破壊的操作");
    expect(result.verdict).toBe("REJECT (BALTHASAR veto)");
    expect(result.votes.BALTHASAR.reason).toContain("fail-safe否決");
  });

  it("rejects when BALTHASAR replies with a malformed vote value", async () => {
    stubFetch((_call, index) => {
      if (index === 1) {
        return chatResponse({ vote: "MAYBE", reason: "x" });
      }
      return chatResponse({ vote: "APPROVE", reason: "ok" });
    });
    const result = await magiVeto(fakeConfigs(), "破壊的操作");
    expect(result.verdict).toBe("REJECT (BALTHASAR veto)");
  });

  it("respects an explicit ABSTAIN from BALTHASAR (deliberate, not a failure)", async () => {
    stubFetch((_call, index) => {
      if (index === 1) {
        return chatResponse({ vote: "ABSTAIN", reason: "判断保留" });
      }
      return chatResponse({ vote: "APPROVE", reason: "ok" });
    });
    const result = await magiVeto(fakeConfigs(), "操作");
    expect(result.votes.BALTHASAR.vote).toBe("ABSTAIN");
    expect(result.verdict).toBe("APPROVE");
  });

  it("a non-BALTHASAR unit failure stays ABSTAIN (2 approvals can pass)", async () => {
    stubFetch((_call, index) => {
      if (index === 2) {
        return new Response("casper down", { status: 500 });
      }
      return chatResponse({ vote: "APPROVE", reason: "ok" });
    });
    const result = await magiVeto(fakeConfigs(), "操作");
    expect(result.votes.CASPER).toEqual({ vote: "ABSTAIN", reason: expect.stringContaining("呼び出しに失敗") });
    expect(result.verdict).toBe("APPROVE");
  });
});

describe("clampMaxTokens (MAGI review finding #3)", () => {
  it("clamps configured values to the absolute provider ceiling", () => {
    expect(clampMaxTokens("MELCHIOR", "deepseek-v4.1-flash", 100_000)).toBe(
      MODEL_MAX_TOKENS.MELCHIOR,
    );
    expect(clampMaxTokens("CASPER", "z-ai/glm-5.3-flash", 50_000)).toBe(50_000);
    expect(clampMaxTokens("CASPER", "z-ai/glm-5.3-flash", 5_000_000)).toBe(ABSOLUTE_MAX_TOKENS);
  });

  it("clamps reasoning models UP to the minimum budget so content is never lost", () => {
    expect(clampMaxTokens("BALTHASAR", "hy4-flash", 1600)).toBe(REASONING_MIN_MAX_TOKENS);
    expect(clampMaxTokens("MELCHIOR", "deepseek-v4.1-flash", 2000)).toBe(REASONING_MIN_MAX_TOKENS);
  });

  it("leaves non-reasoning models alone", () => {
    expect(clampMaxTokens("CASPER", "some-other-model", 1600)).toBe(1600);
  });

  it("is applied by loadUnitConfig for env values and defaults", () => {
    // MELCHIOR defaults to the reasoning model -> default 1600 is clamped up
    const config = loadUnitConfig("MELCHIOR", {
      env: { MELCHIOR_API_KEY: "k" },
      envFile: "Z:/missing/.env.local",
    });
    expect(config.maxTokens).toBe(REASONING_MIN_MAX_TOKENS);

    // huge env value is clamped to the absolute provider ceiling
    const capped = loadUnitConfig("CASPER", {
      env: { CASPER_API_KEY: "k", CASPER_MAX_TOKENS: "9999999" },
      envFile: "Z:/missing/.env.local",
    });
    expect(capped.maxTokens).toBe(ABSOLUTE_MAX_TOKENS);
  });
});

describe("magiReview", () => {
  it("aggregates 3 unit reviews into overall/totalFindings", async () => {
    const { calls } = stubFetch((_call, index) =>
      chatResponse(
        [
          { findings: [{ severity: "high", title: "t1", detail: "d", suggestion: "s" }], overall: "critical" },
          { findings: [{ severity: "low", title: "t2", detail: "d", suggestion: "s" }], overall: "issues" },
          { findings: [], overall: "ok" },
        ][index],
      ),
    );
    const result = await magiReview(fakeConfigs(), "コード本体", "安全性");
    expect(calls).toHaveLength(3);
    expect(result.mode).toBe("review");
    expect(result.overall).toBe("critical");
    expect(result.totalFindings).toBe(2);
    expect(result.units.map((u) => u.unit)).toEqual([...UNITS]);
    expect(result.units[2]!.result).toEqual({ findings: [], overall: "ok" });
  });

  it("returns issues (not ok) when units fail or reply unparseable (finding #6)", async () => {
    stubFetch(() => new Response("down", { status: 500 }));
    const result = await magiReview(fakeConfigs(), "対象");
    expect(result.overall).toBe("issues");
    expect(result.totalFindings).toBe(0);
    expect(String(result.units[0]!.result.error)).toContain("HTTP 500");
  });

  it("treats unparseable replies as unit failures (finding #6)", async () => {
    // BALTHASAR's endpoint always answers in prose, including on the retry.
    stubFetch((call) =>
      String(call.url).includes("/inference/go/")
        ? chatResponse("素の文章")
        : chatResponse({ findings: [{}], overall: "issues" }),
    );
    const result = await magiReview(fakeConfigs(), "対象");
    expect(result.overall).toBe("issues");
    expect(result.totalFindings).toBe(2); // MELCHIOR + CASPER each contributed 1 finding
    expect(result.units[1]!.result).toEqual({
      findings: [],
      overall: "ok",
      error: "(応答を解析できず: JSON以外)",
    });
  });

  it("stays issues when one unit fails but others reported findings", async () => {
    stubFetch((_call, index) =>
      index === 0 ? new Response("down", { status: 500 }) : chatResponse({ findings: [{}], overall: "issues" }),
    );
    const result = await magiReview(fakeConfigs(), "対象");
    expect(result.overall).toBe("issues");
    expect(result.totalFindings).toBe(2);
  });
});
