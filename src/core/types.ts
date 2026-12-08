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
   * Provider-level reasoning effort ("low" | "high" | "max" ...). This is the
   * per-model "reasoning strength" knob: it is sent to the provider as
   * `reasoning_effort` (OpenAI-compatible) rather than being emulated with a
   * token budget. "default" sends nothing.
   */
  reasoningEffort?: ReasoningEffort;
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
 * Provider-level reasoning effort values (OpenAI-compatible `reasoning_effort`).
 * "default" means: send nothing and let the provider decide.
 */
export type ReasoningEffort = "default" | "minimal" | "low" | "medium" | "high" | "max";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "default",
  "minimal",
  "low",
  "medium",
  "high",
  "max",
];

/**
 * Output-token caps per level. These are a SAFETY CEILING only — they are no
 * longer the way "reasoning strength" is expressed (effort goes to the
 * provider via `reasoning_effort`). Kept for callers that want a budget cap.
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
