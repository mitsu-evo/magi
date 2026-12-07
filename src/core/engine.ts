import type {
  ConsultResult,
  MagiDict,
  PlanResult,
  UnitConfig,
  UnitId,
} from "./types.js";
import { PLAN_LETTERS, UNITS } from "./types.js";
import { extractFirstJsonObject } from "./json.js";
import {
  CONSULT_SYNTHESIS_EXTRA,
  CONSULT_SYSTEM_EXTRA,
  PLAN_SYSTEM_EXTRA,
  PLAN_USER_SUFFIX,
  ROLE_PROMPT,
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
