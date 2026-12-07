import * as fs from "node:fs";
import type { UnitConfig, UnitId } from "./types.js";
import { loadEnvFileInto } from "./envfile.js";

export const DEFAULT_BASE_URL: Record<UnitId, string> = {
  MELCHIOR: "https://opencode.ai/inference/openai/v1",
  BALTHASAR: "https://opencode.ai/inference/go/v1",
  CASPER: "https://api.commandcode.ai/provider/v1",
};

export const DEFAULT_MODEL: Record<UnitId, string> = {
  MELCHIOR: "deepseek-v4.1-flash",
  BALTHASAR: "hy4-flash",
  CASPER: "z-ai/glm-5.3-flash",
};

/** Same default the Python server used for consult/plan/veto. */
export const DEFAULT_MAX_TOKENS = 1600;

export const DEFAULT_ENV_FILE = "C:\\AI\\MAGI-System\\.env.local";

export interface LoadConfigOptions {
  /** Environment source. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /** .env.local path. Defaults to $MAGI_ENV_FILE, then DEFAULT_ENV_FILE. */
  envFile?: string;
  /** Per-unit maxTokens override (e.g. 12000 for the reasoning model). */
  maxTokens?: Partial<Record<UnitId, number>>;
}

/**
 * Per-unit config resolution with the same precedence as server.py:
 * real env vars first, then the .env.local file fills the gaps.
 * Raises with server.py's message when an API key is missing.
 */
export function loadUnitConfig(unit: UnitId, options: LoadConfigOptions = {}): UnitConfig {
  const env = options.env ?? process.env;
  const envFile = options.envFile ?? env.MAGI_ENV_FILE ?? DEFAULT_ENV_FILE;

  let fileValues: Record<string, string> | undefined;
  if (fs.existsSync(envFile)) {
    fileValues = {};
    loadEnvFileInto(fileValues, envFile);
  }

  const pick = (field: string): string | undefined =>
    env[`${unit}_${field}`] ?? fileValues?.[`${unit}_${field}`];

  const apiKey = pick("API_KEY") ?? "";
  if (!apiKey) {
    throw new Error(
      `${unit}: API key is not configured. Set ${unit}_API_KEY (env) or fill ${envFile}.`,
    );
  }

  const maxTokensFromEnv = Number(pick("MAX_TOKENS"));
  const maxTokens =
    options.maxTokens?.[unit] ??
    (Number.isFinite(maxTokensFromEnv) && maxTokensFromEnv > 0 ? maxTokensFromEnv : DEFAULT_MAX_TOKENS);

  return {
    baseUrl: pick("BASE_URL") || DEFAULT_BASE_URL[unit],
    apiKey,
    model: pick("MODEL") || DEFAULT_MODEL[unit],
    maxTokens,
  };
}

export function loadUnitConfigs(options: LoadConfigOptions = {}): Record<UnitId, UnitConfig> {
  const units: UnitId[] = ["MELCHIOR", "BALTHASAR", "CASPER"];
  const result = {} as Record<UnitId, UnitConfig>;
  for (const unit of units) {
    result[unit] = loadUnitConfig(unit, options);
  }
  return result;
}
