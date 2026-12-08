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
import { extractFirstJsonObject, parseModelJson } from "./json.js";
import { aggregateReview, normalizeReviewResult } from "./review.js";
import { VOTE_VALUES, vetoDecision, Votes } from "./veto.js";
import type { UnitVote, VoteValue } from "./veto.js";
import {
  CONSULT_SYNTHESIS_EXTRA,
  CONSULT_SYSTEM_EXTRA,
  PLAN_SYSTEM_EXTRA,
  PLAN_USER_SUFFIX,
  REVIEW_SYSTEM_EXTRA,
  ROLE_PROMPT,
  VETO_SYSTEM_EXTRA,
} from "./prompts.js";
import { CLIENT_HEADERS, chatCompletion, DEFAULT_ALLOWED_HOSTS } from "../providers/openaiCompatible.js";

export const DEFAULT_TIMEOUT_MS = 180_000;

export interface MagiCallOptions {
  /** Per-call HTTP timeout override. */
  timeoutMs?: number;
  /** Additional trusted hosts for baseUrl (beyond the built-in allow-list). */
  allowedHosts?: string[];
  /**
   * Units that participate in this deliberation (default: all three).
   * Selecting fewer units lowers cost; skipped units are reported as such.
   */
  participants?: UnitId[];
  /**
   * Progress hook for live UIs: fires when a unit call starts and when it
   * settles (fulfilled → "done", rejected → "error"). The callback runs on
   * the caller's event loop; failures inside the callback are the caller's
   * responsibility and must not break the deliberation.
   */
  onUnit?: (unit: UnitId, state: "running" | "done" | "error") => void;
  /** consult only: the synthesis (integration) step progress. */
  onSynthesis?: (state: "running" | "done" | "error") => void;
}

/** Units actually called for this run (never empty; falls back to all). */
function participantsOf(options: MagiCallOptions | undefined): UnitId[] {
  const selected = options?.participants?.filter((unit) => UNITS.includes(unit)) ?? [];
  return selected.length > 0 ? selected : [...UNITS];
}

/**
 * veto は BALTHASAR の一票否決が成立条件なので、呼び出し側が参加指定から
 * 外していても強制的に含める（fail-open を防ぐ）。core 側で保証することで、
 * 拡張・MCP・CLI のどの入口からでも拒否権席が欠けない。
 */
function vetoParticipants(options: MagiCallOptions | undefined): UnitId[] {
  const selected = participantsOf(options);
  return selected.includes("BALTHASAR") ? selected : [...UNITS];
}

/** Wraps a unit call with start/settle notifications (see MagiCallOptions.onUnit). */
function trackUnit<T>(
  options: MagiCallOptions | undefined,
  unit: UnitId,
  call: () => Promise<T>,
): Promise<T> {
  if (!options?.onUnit) {
    return call();
  }
  options.onUnit(unit, "running");
  return call().then(
    (value) => {
      options.onUnit?.(unit, "done");
      return value;
    },
    (err) => {
      options.onUnit?.(unit, "error");
      throw err;
    },
  );
}

function timeoutFor(options: MagiCallOptions | undefined): number {
  return options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Calls a unit and insists on JSON.
 *
 * Some models answer in prose or stop mid-object. When the first reply does
 * not parse, one retry is made with a terse repair instruction appended to
 * the system prompt (cheap: no extra context is resent beyond the original
 * messages). Repaired output is flagged so callers can note it.
 */
async function callUnitJson(
  unit: UnitId,
  config: UnitConfig,
  systemExtra: string,
  userMessage: string,
  timeoutMs: number,
  allowedHosts: string[],
): Promise<{ json: Record<string, unknown> | null; repaired: boolean; extracted: boolean; raw: string }> {
  const first = await callUnit(unit, config, systemExtra, userMessage, timeoutMs, allowedHosts);
  const parsed = parseModelJson(first);
  if (parsed) {
    return { json: parsed.value, repaired: parsed.repaired, extracted: parsed.extracted, raw: first };
  }
  const retryInstruction =
    "\n\n前回の応答はJSONとして解釈できなかった。今回はJSONオブジェクトを1つだけ、説明も記号の装飾もなしで出力すること。";
  const second = await callUnit(
    unit,
    config,
    systemExtra + retryInstruction,
    userMessage,
    timeoutMs,
    allowedHosts,
  );
  const retried = parseModelJson(second);
  return {
    json: retried?.value ?? null,
    repaired: retried?.repaired ?? false,
    extracted: retried?.extracted ?? false,
    raw: second,
  };
}

async function callUnit(
  unit: UnitId,
  config: UnitConfig,
  systemExtra: string,
  userMessage: string,
  timeoutMs: number,
  allowedHosts: string[],
): Promise<string> {
  // MAGI review finding #11: the OpenCode session headers are an endpoint
  // requirement of opencode.ai only — never send them to third-party
  // providers (CASPER).
  let extraHeaders: Record<string, string> | undefined;
  try {
    const host = new URL(config.baseUrl).hostname;
    if (host === "opencode.ai" || host.endsWith(".opencode.ai")) {
      extraHeaders = CLIENT_HEADERS;
    }
  } catch {
    extraHeaders = undefined;
  }
  const completion = await chatCompletion({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.model,
    system: ROLE_PROMPT[unit] + "\n" + systemExtra,
    user: userMessage,
    maxTokens: config.maxTokens,
    timeoutMs,
    extraHeaders,
    allowedHosts,
    jsonMode: config.jsonMode,
    reasoningEffort: config.reasoningEffort,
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
  options: MagiCallOptions = {},
): Promise<ConsultResult> {
  const userMessage = consultUserMessage(topic, context);
  const unitsCalled = participantsOf(options);

  const settled = await Promise.allSettled(
    unitsCalled.map((unit) =>
      trackUnit(options, unit, () =>
        callUnitJson(
          unit,
          configs[unit],
          CONSULT_SYSTEM_EXTRA,
          userMessage,
          timeoutFor(options),
          options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
        ),
      ),
    ),
  );

  const units = unitsCalled.map((unit, index) => {
    const run = settled[index]!;
    const model = configs[unit].model;
    if (run.status !== "fulfilled") {
      return { unit, model, result: { analysis: `(呼び出しに失敗: ${errorMessage(run.reason)})` } };
    }
    return {
      unit,
      model,
      result: run.value.json ?? { analysis: run.value.raw.trim() },
    };
  });

  let synthesis: MagiDict;
  try {
    options.onSynthesis?.("running");
    // The synthesis unit must be one of the participants; callers normally
    // pass CASPER (the practical seat) unless it was deselected.
    const synthesizer: UnitId = unitsCalled.includes("CASPER") ? "CASPER" : unitsCalled[0]!;
    const summaryRaw = await callUnit(
      synthesizer,
      configs[synthesizer],
      CONSULT_SYNTHESIS_EXTRA,
      `## ${units.length}ユニットの分析\n` + JSON.stringify(units, null, 2),
      timeoutFor(options),
      options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
    );
    synthesis = extractFirstJsonObject(summaryRaw) ?? { summary: summaryRaw.trim() };
    options.onSynthesis?.("done");
  } catch (err) {
    options.onSynthesis?.("error");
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
  options: MagiCallOptions = {},
): Promise<PlanResult> {
  const userMessage = planUserMessage(topic, context);
  const unitsCalled = participantsOf(options);

  const settled = await Promise.allSettled(
    unitsCalled.map((unit) =>
      trackUnit(options, unit, () =>
        callUnitJson(
          unit,
          configs[unit],
          PLAN_SYSTEM_EXTRA,
          userMessage,
          timeoutFor(options),
          options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
        ),
      ),
    ),
  );

  const plans = unitsCalled.map((unit, index) => {
    const letter = PLAN_LETTERS[index]!;
    const run = settled[index]!;
    if (run.status !== "fulfilled") {
      return { plan: letter, unit, summary: "", error: errorMessage(run.reason) };
    }
    return {
      plan: letter,
      ...(run.value.json ?? { summary: run.value.raw.trim() }),
      unit,
    };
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
  options: MagiCallOptions = {},
): Promise<ReviewResult> {
  const userMessage = `## 対象\n${subject}\n\n## 重点\n${focus || "(指定なし)"}`;
  const unitsCalled = participantsOf(options);

  const settled = await Promise.allSettled(
    unitsCalled.map((unit) =>
      trackUnit(options, unit, () =>
        callUnitJson(
          unit,
          configs[unit],
          REVIEW_SYSTEM_EXTRA,
          userMessage,
          timeoutFor(options),
          options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
        ),
      ),
    ),
  );

  const units = unitsCalled.map((unit, index) => {
    const run = settled[index]!;
    const model = configs[unit].model;
    if (run.status !== "fulfilled") {
      return {
        unit,
        model,
        result: { findings: [], overall: "ok", error: errorMessage(run.reason) },
      };
    }
    if (!run.value.json) {
      // Fail-safe (finding #6): an unparseable reply means the unit could
      // not review — surface it instead of pretending the unit said "ok".
      return {
        unit,
        model,
        result: { findings: [], overall: "ok", error: "(応答を解析できず: JSON以外)" },
      };
    }
    return {
      unit,
      model,
      result: normalizeReviewResult(run.value.json, "ok", {
        repaired: run.value.repaired,
        extracted: run.value.extracted,
      }),
    };
  });

  const aggregate = aggregateReview(units);
  // Fail-safe (finding #6): unit failures must not read as a clean "ok".
  const failedUnits = units.filter((u) => typeof u.result.error === "string").length;
  return {
    mode: "review",
    overall: failedUnits > 0 && aggregate.overall === "ok" ? "issues" : aggregate.overall,
    totalFindings: aggregate.totalFindings,
    units,
  };
}

/**
 * 否決モード(多数決): 破壊的・不可逆な操作の実行前ゲート。
 * BALTHASARのREJECTは一票否決（vetoDecision 純関数で判定）。
 *
 * Fail-safe (MAGI review finding #1): BALTHASARの呼び出し失敗・応答不正は
 * ABSTAINではなく REJECT に倒す。そうしないとBALTHASARが応答できない状況で
 * 他ユニットの賛成だけで破壊的操作が承認され得る（fail-open）。
 * ただしBALTHASARが明示的に投票した ABSTAIN は尊重する。
 * 他ユニットの失敗は従来どおり ABSTAIN。
 */
export async function magiVeto(
  configs: Record<UnitId, UnitConfig>,
  action: string,
  context = "",
  options: MagiCallOptions = {},
): Promise<VetoResult> {
  const userMessage = `## 提案された操作\n${action}\n\n## 影響・補足\n${context || "(なし)"}`;
  const unitsCalled = vetoParticipants(options);

  const settled = await Promise.allSettled(
    unitsCalled.map((unit) =>
      trackUnit(options, unit, () =>
        callUnitJson(
          unit,
          configs[unit],
          VETO_SYSTEM_EXTRA,
          userMessage,
          timeoutFor(options),
          options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS,
        ),
      ),
    ),
  );

  const votes = {} as Votes;
  UNITS.forEach((unit) => {
    const index = unitsCalled.indexOf(unit);
    votes[unit] =
      index >= 0
        ? normalizeUnitVote(unit, settled[index]!)
        : { vote: "ABSTAIN", reason: "(このセッションでは不参加)" };
  });

  return { mode: "veto", verdict: vetoDecision(votes), votes };
}

function normalizeUnitVote(
  unit: UnitId,
  run: PromiseSettledResult<{
    json: Record<string, unknown> | null;
    repaired: boolean;
    extracted: boolean;
    raw: string;
  }>,
): UnitVote {
  const failSafe = unit === "BALTHASAR";

  if (run.status !== "fulfilled") {
    const message = errorMessage(run.reason);
    return failSafe
      ? { vote: "REJECT", reason: `fail-safe否決（呼び出しに失敗）: ${message}` }
      : { vote: "ABSTAIN", reason: `(呼び出しに失敗: ${message})` };
  }

  // A repaired or partial reply is not trustworthy enough to cast a vote:
  // a flipped APPROVE on a truncated `"vote":"APPROVE` would fail open.
  if (run.value.repaired) {
    const snippet = run.value.raw.trim().slice(0, 80);
    return failSafe
      ? { vote: "REJECT", reason: `fail-safe否決（応答が不完全）: ${snippet}` }
      : { vote: "ABSTAIN", reason: "(応答が不完全)" };
  }

  const raw = run.value.json?.vote;
  const valid: VoteValue | undefined =
    typeof raw === "string" && (VOTE_VALUES as readonly string[]).includes(raw)
      ? (raw as VoteValue)
      : undefined;

  if (!valid) {
    const snippet = run.value.raw.trim().slice(0, 80);
    return failSafe
      ? { vote: "REJECT", reason: `fail-safe否決（応答を解析できず）: ${snippet}` }
      : { vote: "ABSTAIN", reason: "(応答を解析できず)" };
  }

  const reason = typeof run.value.json?.reason === "string" ? run.value.json.reason : "";
  return { vote: valid, reason };
}
