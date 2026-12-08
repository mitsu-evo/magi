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
   * Ask the provider for a JSON-only reply. All three providers accept
   * `response_format: {type: "json_object"}` (verified live 2026-12), which
   * removes most prose-around-JSON failures. Off by default so providers
   * that reject the field keep working.
   */
  jsonMode?: boolean;
}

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
