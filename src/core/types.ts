export type UnitId = "MELCHIOR" | "BALTHASAR" | "CASPER";

export const UNITS: readonly UnitId[] = ["MELCHIOR", "BALTHASAR", "CASPER"];

export const PLAN_LETTERS = ["A", "B", "C"] as const;

export interface UnitConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * Per-unit completion token budget. Reasoning models (e.g. BALTHASAR's
   * hy4-flash) spend tokens on `reasoning_content` before any visible
   * content is emitted, so the 1600 the Python server used leaves their
   * `content` empty (finish_reason: length). Use a large budget for them.
   */
  maxTokens: number;
  /**
   * Reasoning strength preset chosen per unit in the UI (low | medium | high |
   * max). It maps onto maxTokens in the extension; the core only records it so
   * reports can show what was used.
   */
  reasoning?: ReasoningLevel;
  /**
   * Ask the provider for a JSON-only reply. All three providers accept
   * `response_format: {type: "json_object"}` (verified live 2026-12), which
   * removes most prose-around-JSON failures. Off by default so providers
   * that reject the field keep working.
   */
  jsonMode?: boolean;
}

/** Reasoning strength presets exposed in the sidebar input bar. */
export type ReasoningLevel = "low" | "medium" | "high" | "max";

export const REASONING_LEVELS: readonly ReasoningLevel[] = ["low", "medium", "high", "max"];

/**
 * Maximum output budget per reasoning level. Values stay within what the
 * three providers accept and are used as an UPPER CAP (never a raise): the
 * session budget is min(configured maxTokens, level cap), so a unit that is
 * configured conservatively stays conservative.
 */
export const REASONING_MAX_TOKENS: Record<ReasoningLevel, number> = {
  low: 8_000,
  medium: 32_000,
  high: 131_072,
  max: 262_144,
};

/** Default level when the UI does not say otherwise. */
export const DEFAULT_REASONING: ReasoningLevel = "high";

/** Loose dict to mirror the Python server's JSON payloads. */
export type MagiDict = Record<string, unknown>;

export interface UnitOutcome {
  unit: UnitId;
  model: string;
  result: MagiDict;
}

export interface ConsultResult {
  mode: "consult";
  synthesis: MagiDict;
  units: UnitOutcome[];
}

export interface PlanEntry {
  plan: string;
  unit: UnitId;
  [key: string]: unknown;
}

export interface PlanResult {
  mode: "plan";
  plans: PlanEntry[];
}

export interface ReviewResult {
  mode: "review";
  overall: "ok" | "issues" | "critical";
  totalFindings: number;
  units: UnitOutcome[];
}

export interface VetoResult {
  mode: "veto";
  verdict: string;
  votes: Record<UnitId, { vote: string; reason: string }>;
}
