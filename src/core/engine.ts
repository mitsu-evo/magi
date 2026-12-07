import type {
  ConsultResult,
  MagiDict,
  PlanResult,
  ReviewResult,
  UnitConfig,
  UnitId,
  VetoResult,
} from "./types.js";
import { PLAN_LETTERS, UNITS } from "./types.js";
import { extractFirstJsonObject } from "./json.js";
import { aggregateReview } from "./review.js";
import { normalizeVoteResult, vetoDecision, Votes } from "./veto.js";
import {
  CONSULT_SYNTHESIS_EXTRA,
  CONSULT_SYSTEM_EXTRA,
  PLAN_SYSTEM_EXTRA,
  PLAN_USER_SUFFIX,
  REVIEW_SYSTEM_EXTRA,
  ROLE_PROMPT,
  VETO_SYSTEM_EXTRA,
} from "./prompts.js";
import { CLIENT_HEADERS, chatCompletion } from "../providers/openaiCompatible.js";

const TIMEOUT_MS = 180_000;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function callUnit(
  unit: UnitId,
  config: UnitConfig,
  systemExtra: string,
  userMessage: string,
): Promise<string> {
  const completion = await chatCompletion({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    system: ROLE_PROMPT[unit] + "\n" + systemExtra,
    user: userMessage,
    maxTokens: config.maxTokens,
    timeoutMs: TIMEOUT_MS,
    extraHeaders: CLIENT_HEADERS,
  });
  return completion.content;
}

/** Same JSON-only instruction payload the Python consult/plan flows used. */
function consultUserMessage(topic: string, context: string): string {
  return `## 相談\n${topic}\n\n## 補足コンテキスト\n${context || "(なし)"}`;
}

function planUserMessage(topic: string, context: string): string {
  return `## 目標\n${topic}\n\n## 補足コンテキスト\n${context || "(なし)"}${PLAN_USER_SUFFIX}`;
}

/**
 * 審議モード: 3ユニットの分析を統合して1つの回答を返す。多数決なし。
 * Python版との差異: asyncio.gather の fail-fast ではなく
 * Promise.allSettled でユニット単位の失敗を正規化し、他のユニットと
 * 統合を続行する（Plan A: 全体を落とさない）。
 */
export async function magiConsult(
  configs: Record<UnitId, UnitConfig>,
  topic: string,
  context = "",
): Promise<ConsultResult> {
  const userMessage = consultUserMessage(topic, context);

  const settled = await Promise.allSettled(
    UNITS.map((unit) => callUnit(unit, configs[unit], CONSULT_SYSTEM_EXTRA, userMessage)),
  );

  const units = UNITS.map((unit, index) => {
    const run = settled[index]!;
    const model = configs[unit].model;
    if (run.status !== "fulfilled") {
      return { unit, model, result: { analysis: `(呼び出しに失敗: ${errorMessage(run.reason)})` } };
    }
    const parsed = extractFirstJsonObject(run.value);
    return { unit, model, result: parsed ?? { analysis: run.value.trim() } };
  });

  let synthesis: MagiDict;
  try {
    const summaryRaw = await callUnit(
      "CASPER",
      configs.CASPER,
      CONSULT_SYNTHESIS_EXTRA,
      "## 3ユニットの分析\n" + JSON.stringify(units, null, 2),
    );
    synthesis = extractFirstJsonObject(summaryRaw) ?? { summary: summaryRaw.trim() };
  } catch (err) {
    synthesis = {
      summary: `(統合に失敗: ${errorMessage(err)})`,
      agreed: [],
      disagreed: [],
      recommendation: "",
    };
  }

  return { mode: "consult", synthesis, units };
}

/**
 * 立案モード: 3ユニットがそれぞれ別のプラン(A/B/C)を並列作成して返す。
 * ユニット失敗時も他のプランは返す（Plan A: allSettled 正規化）。
 */
export async function magiPlan(
  configs: Record<UnitId, UnitConfig>,
  topic: string,
  context = "",
): Promise<PlanResult> {
  const userMessage = planUserMessage(topic, context);

  const settled = await Promise.allSettled(
    UNITS.map((unit) => callUnit(unit, configs[unit], PLAN_SYSTEM_EXTRA, userMessage)),
  );

  const plans = UNITS.map((unit, index) => {
    const letter = PLAN_LETTERS[index]!;
    const run = settled[index]!;
    if (run.status !== "fulfilled") {
      return { plan: letter, unit, summary: "", error: errorMessage(run.reason) };
    }
    const parsed = extractFirstJsonObject(run.value);
    return { plan: letter, ...(parsed ?? { summary: run.value.trim() }), unit };
  });

  return { mode: "plan", plans };
}

/**
 * 審査モード: 同じ対象を3ユニット(MELCHIOR=正確性, BALTHASAR=安全/倫理,
 * CASPER=品質/実用性)で視点違いレビューし、指摘を統合して返す。
 * 差異: Python版は review のみ max_tokens=2000 を別途使用していたが、
 * TSコアはユニット別 maxTokens 設定に統一（推論モデル対策）。
 */
export async function magiReview(
  configs: Record<UnitId, UnitConfig>,
  subject: string,
  focus = "",
): Promise<ReviewResult> {
  const userMessage = `## 対象\n${subject}\n\n## 重点\n${focus || "(指定なし)"}`;

  const settled = await Promise.allSettled(
    UNITS.map((unit) => callUnit(unit, configs[unit], REVIEW_SYSTEM_EXTRA, userMessage)),
  );

  const units = UNITS.map((unit, index) => {
    const run = settled[index]!;
    const model = configs[unit].model;
    if (run.status !== "fulfilled") {
      return {
        unit,
        model,
        result: { findings: [], overall: "ok", error: errorMessage(run.reason) },
      };
    }
    const parsed = extractFirstJsonObject(run.value);
    return { unit, model, result: parsed ?? { findings: [], overall: "ok" } };
  });

  const aggregate = aggregateReview(units);
  return {
    mode: "review",
    overall: aggregate.overall,
    totalFindings: aggregate.totalFindings,
    units,
  };
}

/**
 * 否決モード(多数決): 破壊的・不可逆な操作の実行前ゲート。
 * BALTHASARのREJECTは一票否決（vetoDecision 純関数で判定）。
 * ユニット呼び出しに失敗した場合は ABSTAIN として扱う。
 */
export async function magiVeto(
  configs: Record<UnitId, UnitConfig>,
  action: string,
  context = "",
): Promise<VetoResult> {
  const userMessage = `## 提案された操作\n${action}\n\n## 影響・補足\n${context || "(なし)"}`;

  const settled = await Promise.allSettled(
    UNITS.map((unit) => callUnit(unit, configs[unit], VETO_SYSTEM_EXTRA, userMessage)),
  );

  const votes = {} as Votes;
  UNITS.forEach((unit, index) => {
    const run = settled[index]!;
    if (run.status !== "fulfilled") {
      votes[unit] = { vote: "ABSTAIN", reason: `(呼び出しに失敗: ${errorMessage(run.reason)})` };
      return;
    }
    votes[unit] = normalizeVoteResult(extractFirstJsonObject(run.value));
  });

  return { mode: "veto", verdict: vetoDecision(votes), votes };
}
