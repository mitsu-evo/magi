export { extractFirstJsonObject } from "./core/json.js";
export { loadEnvFileInto } from "./core/envfile.js";
export {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_MAX_TOKENS_BY_UNIT,
  defaultEnvFile,
  MODEL_MAX_TOKENS,
  ABSOLUTE_MAX_TOKENS,
  REASONING_MIN_MAX_TOKENS,
  clampMaxTokens,
  PROFILE_NAME_PATTERN,
  validateProfileName,
  parseProfileList,
  profileConfigKey,
  configuredDefaultProfile,
  rawDefaultProfile,
  resolveProfileName,
  listProfiles,
  normalizeEndpoint,
  redactEndpoint,
  loadConfigSnapshot,
  inspectUnitConfig,
  summarizeProfiles,
  removeEnvFileKeys,
  loadUnitConfig,
  loadUnitConfigs,
} from "./core/config.js";
export { compressSubject, DEFAULT_SUBJECT_BUDGET } from "./core/compress.js";
export type { CompressOptions } from "./core/compress.js";
export type {
  ConfigValueOrigin,
  LoadConfigOptions,
  LoadedConfigSnapshot,
  ProfileSummary,
  UnitConfigOrigins,
  UnitConfigPreview,
} from "./core/config.js";
export {
  ROLE_PROMPT,
  CONSULT_SYSTEM_EXTRA,
  CONSULT_SYNTHESIS_EXTRA,
  PLAN_SYSTEM_EXTRA,
  PLAN_USER_SUFFIX,
} from "./core/prompts.js";
export { magiConsult, magiPlan, magiReview, magiVeto, DEFAULT_TIMEOUT_MS } from "./core/engine.js";
export type { MagiCallOptions } from "./core/engine.js";
export { normalizeVoteResult, vetoDecision, VOTE_VALUES } from "./core/veto.js";
export type { VoteValue, UnitVote, Votes } from "./core/veto.js";
export { aggregateReview } from "./core/review.js";
export type { ReviewAggregate } from "./core/review.js";
export {
  SESSION_ID,
  CLIENT_HEADERS,
  chatCompletion,
  assertSecureBaseUrl,
  sanitizeErrorBody,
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
