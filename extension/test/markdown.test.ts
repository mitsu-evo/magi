import { afterEach, describe, expect, it, vi } from "vitest";
import { renderConsult, renderPlan, renderReview, renderVeto } from "../src/markdown.js";
import type { ConsultResult, PlanResult, ReviewResult, VetoResult } from "../../src/core/types.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const planResult: PlanResult = {
  mode: "plan",
  plans: [
    {
      plan: "A",
      unit: "MELCHIOR",
      plan_name: "コア先行",
      summary: "要点まとめ",
      steps: ["手順1", "手順2"],
      pros: ["利点1"],
      cons: ["欠点1"],
      risks: ["リスク1"],
      effort: "low",
    },
    {
      plan: "B",
      unit: "BALTHASAR",
      summary: "",
      error: "HTTP 500: boom",
    },
  ],
};

const consultResult: ConsultResult = {
  mode: "consult",
  synthesis: {
    summary: "統合された結論",
    agreed: ["合意A"],
    disagreed: ["分裂B"],
    recommendation: "推奨はこれ",
  },
  units: [
    { unit: "MELCHIOR", model: "m1", result: { analysis: "論理的分析", concerns: ["懸念"], recommendation: "一文" } },
    { unit: "BALTHASAR", model: "m2", result: { analysis: "安全分析" } },
  ],
};

const reviewResult: ReviewResult = {
  mode: "review",
  overall: "critical",
  totalFindings: 2,
  units: [
    {
      unit: "MELCHIOR",
      model: "m1",
      result: {
        findings: [
          { severity: "high", title: "危険パス無検証", detail: "詳細説明", suggestion: "ガードを入れる" },
          { severity: "low", title: "軽微な指摘" },
        ],
        overall: "critical",
      },
    },
    { unit: "BALTHASAR", model: "m2", result: { findings: [], overall: "ok", error: "HTTP 503" } },
  ],
};

const vetoResult: VetoResult = {
  mode: "veto",
  verdict: "REJECT (BALTHASAR veto)",
  votes: {
    MELCHIOR: { vote: "APPROVE", reason: "可逆である" },
    BALTHASAR: { vote: "REJECT", reason: "取り返しがつかない | 危険" },
    CASPER: { vote: "APPROVE", reason: "問題なし" },
  },
};

describe("renderPlan", () => {
  it("renders plan sections with steps/pros/cons/risks and effort", () => {
    const md = renderPlan(planResult);
    expect(md).toContain("# MAGI Plan（立案）");
    expect(md).toContain("## プランA — コア先行 (MELCHIOR-1 (科学者))");
    expect(md).toContain("### 手順");
    expect(md).toContain("- 手順1");
    expect(md).toContain("### 利点");
    expect(md).toContain("### 欠点");
    expect(md).toContain("### リスク");
    expect(md).toContain("**工数**: `low`");
  });

  it("renders unit failures as a warning quote", () => {
    const md = renderPlan(planResult);
    expect(md).toContain("## プランB — (無題) (BALTHASAR-2 (母))");
    expect(md).toContain("> ⚠️ 呼び出し失敗: HTTP 500: boom");
  });
});

describe("renderConsult", () => {
  it("renders synthesis first, then per-unit analyses", () => {
    const md = renderConsult(consultResult);
    expect(md).toContain("# MAGI Consult（審議）");
    expect(md).toContain("## 統合結論");
    expect(md).toContain("### 要約");
    expect(md).toContain("統合された結論");
    expect(md).toContain("### 合意点");
    expect(md).toContain("- 合意A");
    expect(md).toContain("### 意見が割れた点");
    expect(md).toContain("### 最終推奨");
    expect(md.indexOf("統合された結論")).toBeLessThan(md.indexOf("論理的分析"));
    expect(md).toContain("### MELCHIOR-1 (科学者) — `m1`");
    expect(md).toContain("- 懸念");
    expect(md).toContain("### 推奨");
  });
});

describe("renderReview", () => {
  it("renders critical banner and per-severity findings", () => {
    const md = renderReview(reviewResult);
    expect(md).toContain("# MAGI Review（審査）");
    expect(md).toContain("🚨 **CRITICAL**（指摘 2件）");
    expect(md).toContain("### 🔴 [high] 危険パス無検証");
    expect(md).toContain("詳細説明");
    expect(md).toContain("**改善案**: ガードを入れる");
    expect(md).toContain("### 🟢 [low] 軽微な指摘");
  });

  it("renders unit failures and empty findings", () => {
    const md = renderReview(reviewResult);
    expect(md).toContain("> ⚠️ 呼び出し失敗: HTTP 503");
  });
});

describe("renderReview severity sort/filter", () => {
  const unsorted: ReviewResult = {
    mode: "review",
    overall: "issues",
    totalFindings: 3,
    units: [
      {
        unit: "MELCHIOR",
        model: "m1",
        result: {
          findings: [
            { severity: "low", title: "L" },
            { severity: "high", title: "H" },
            { severity: "medium", title: "M" },
          ],
          overall: "issues",
        },
      },
    ],
  };

  it("sorts findings high -> medium -> low within a unit", () => {
    const md = renderReview(unsorted);
    expect(md.indexOf("[high] H")).toBeLessThan(md.indexOf("[medium] M"));
    expect(md.indexOf("[medium] M")).toBeLessThan(md.indexOf("[low] L"));
  });

  it("filters findings below minSeverity (finding #8 detail tuning)", () => {
    const md = renderReview(unsorted, { minSeverity: "medium" });
    expect(md).toContain("[high] H");
    expect(md).toContain("[medium] M");
    expect(md).not.toContain("[low] L");
  });

  it("keeps everything at the default minSeverity low", () => {
    const md = renderReview(unsorted, { minSeverity: "low" });
    expect(md).toContain("[high] H");
    expect(md).toContain("[medium] M");
    expect(md).toContain("[low] L");
  });
});

describe("renderVeto", () => {
  it("renders verdict banner, vote table and veto note", () => {
    const md = renderVeto(vetoResult);
    expect(md).toContain("# MAGI Veto（否決ゲート）");
    expect(md).toContain("## 判定: 🚫 **否決**");
    expect(md).toContain("`REJECT (BALTHASAR veto)`");
    expect(md).toContain("| MELCHIOR-1 (科学者) | APPROVE | 可逆である |");
    expect(md).toContain("BALTHASAR-2 (母) | REJECT | 取り返しがつかない \\| 危険 |");
    expect(md).toContain("BALTHASAR（安全担当）の一票否決が発動");
  });

  it("renders approve without the veto note", () => {
    const md = renderVeto({
      mode: "veto",
      verdict: "APPROVE",
      votes: {
        MELCHIOR: { vote: "APPROVE", reason: "ok" },
        BALTHASAR: { vote: "APPROVE", reason: "ok" },
        CASPER: { vote: "APPROVE", reason: "ok" },
      },
    });
    expect(md).toContain("## 判定: ✅ **承認**");
    expect(md).not.toContain("一票否決が発動");
  });
});
