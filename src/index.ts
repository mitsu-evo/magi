export { extractFirstJsonObject } from "./core/json.js";
export { loadEnvFileInto } from "./core/envfile.js";
export {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_ENV_FILE,
  loadUnitConfig,
  loadUnitConfigs,
} from "./core/config.js";
export type { LoadConfigOptions } from "./core/config.js";
export {
  ROLE_PROMPT,
  CONSULT_SYSTEM_EXTRA,
  CONSULT_SYNTHESIS_EXTRA,
  PLAN_SYSTEM_EXTRA,
  PLAN_USER_SUFFIX,
} from "./core/prompts.js";
export { magiConsult, magiPlan, magiReview, magiVeto } from "./core/engine.js";
export { normalizeVoteResult, vetoDecision, VOTE_VALUES } from "./core/veto.js";
export type { VoteValue, UnitVote, Votes } from "./core/veto.js";
export { aggregateReview } from "./core/review.js";
export type { ReviewAggregate } from "./core/review.js";
export {
  SESSION_ID,
  CLIENT_HEADERS,
  chatCompletion,
} from "./providers/openaiCompatible.js";
export type { ChatCompletionOptions, ChatCompletionResult } from "./providers/openaiCompatible.js";
export type {
  UnitId,
  UnitConfig,
  MagiDict,
  UnitOutcome,
  ConsultResult,
  PlanEntry,
  PlanResult,
  ReviewResult,
  VetoResult,
} from "./core/types.js";
export { UNITS, PLAN_LETTERS } from "./core/types.js";
