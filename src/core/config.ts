import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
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

/** Same default used when a unit has no explicit budget. */
export const DEFAULT_MAX_TOKENS = 1600;

/**
 * Per-unit defaults. Reasoning models need a large output budget (measured:
 * ~47 K characters of reasoning for a 35 KB review), otherwise their content
 * comes back empty. Stating it here keeps `DEFAULT_MAX_TOKENS` meaningful for
 * non-reasoning units instead of being overridden by the clamp on every call.
 */
export const DEFAULT_MAX_TOKENS_BY_UNIT: Record<UnitId, number> = {
  MELCHIOR: 131_072,
  BALTHASAR: 131_072,
  CASPER: 8_000,
};

/**
 * Per-unit OUTPUT token caps.
 *
 * Measured 2026-12: all three providers accept up to 1_048_576 for
 * `max_tokens` (verified with a trivial prompt; billing is per generated
 * token, so an oversized ceiling costs nothing by itself). A huge ceiling
 * only risks runaway latency, so the practical cap is much lower.
 */
export const MODEL_MAX_TOKENS: Record<UnitId, number> = {
  MELCHIOR: 131_072,
  BALTHASAR: 131_072,
  CASPER: 131_072,
};

/** Absolute ceiling accepted by all providers (explicit opt-in only). */
export const ABSOLUTE_MAX_TOKENS = 1_048_576;

/**
 * Reasoning models emit reasoning_content before any visible content; a small
 * budget is spent entirely on reasoning and the content comes back empty
 * (finish_reason=length). Measured: a 35 KB review subject consumed ~47 K
 * characters of reasoning (~15-20 K tokens), so 128 K is comfortably enough
 * while still bounding runaway output.
 */
export const REASONING_MIN_MAX_TOKENS = 131_072;
const REASONING_MODELS = new Set(["deepseek-v4.1-flash", "hy4-flash"]);

export function clampMaxTokens(unit: UnitId, model: string, maxTokens: number): number {
  let value = maxTokens;
  if (REASONING_MODELS.has(model) && value < REASONING_MIN_MAX_TOKENS) {
    value = REASONING_MIN_MAX_TOKENS;
  }
  return Math.min(value, ABSOLUTE_MAX_TOKENS);
}

/**
 * Default .env file, resolved in this order:
 *   1. $MAGI_ENV_FILE
 *   2. <repo>/.env.local  (next to package.json — the portable default)
 *   3. legacy absolute path, only if it happens to exist
 *
 * This keeps a checkout working from any directory instead of assuming
 * one machine's layout.
 */
export function defaultEnvFile(): string {
  const fromEnv = process.env.MAGI_ENV_FILE;
  if (fromEnv) {
    return fromEnv;
  }
  // dist/core/config.js -> repo root is two levels up.
  try {
    const url = new URL("../../.env.local", import.meta.url);
    const candidate = fileURLToPath(url);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  } catch {
    // fall through
  }
  return fileURLToPath(new URL("../../.env.local", import.meta.url));
}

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
  const envFile = options.envFile ?? defaultEnvFile();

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
  const model = pick("MODEL") || DEFAULT_MODEL[unit];
  const fallbackTokens = DEFAULT_MAX_TOKENS_BY_UNIT[unit];
  const maxTokens =
    options.maxTokens?.[unit] ??
    (Number.isFinite(maxTokensFromEnv) && maxTokensFromEnv > 0 ? maxTokensFromEnv : fallbackTokens);
  // JSON mode is on unless explicitly disabled per unit.
  const jsonFlag = (pick("JSON_MODE") ?? "true").toLowerCase();
  const jsonMode = jsonFlag !== "false" && jsonFlag !== "0" && jsonFlag !== "no";

  return {
    baseUrl: pick("BASE_URL") || DEFAULT_BASE_URL[unit],
    apiKey,
    model,
    maxTokens: clampMaxTokens(unit, model, maxTokens),
    jsonMode,
  };
}

/**
 * Updates specific KEY=VALUE entries in a .env file while preserving every
 * other line (comments, ordering, blank lines). Missing keys are appended.
 *
 * API keys are rejected on purpose: they must not travel through model
 * context. Point users at .env.local editing or the VS Code extension's
 * SecretStorage import instead.
 */
export function updateEnvFileKeys(
  path: string,
  entries: Record<string, string>,
): { changed: string[] } {
  const keys = Object.keys(entries);
  if (keys.length === 0) {
    return { changed: [] };
  }
  const invalidKeys = keys.filter((key) => !/^[A-Z][A-Z0-9_]*$/.test(key));
  if (invalidKeys.length > 0) {
    throw new Error(`invalid key name(s): ${invalidKeys.join(", ")}`);
  }
  // Only _API_KEY is a secret here. Careful: a substring check for "TOKEN"
  // would also reject *_MAX_TOKENS, which is not sensitive.
  const secretKeys = keys.filter((key) => key.endsWith("_API_KEY"));
  if (secretKeys.length > 0) {
    throw new Error(
      `refusing to write secret key(s) via this path: ${secretKeys.join(", ")}. ` +
        "Edit .env.local directly or use the VS Code extension's SecretStorage import.",
    );
  }

  const text = fs.existsSync(path) ? fs.readFileSync(path, "utf-8") : "";
  const lines = text.length === 0 ? [] : text.split(/\r?\n/);
  const seen = new Set<string>();
  const out: string[] = [];

  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match && entries[match[1]!] !== undefined) {
      const key = match[1]!;
      out.push(`${key}=${entries[key]}`);
      seen.add(key);
    } else {
      out.push(line);
    }
  }
  // Drop trailing blank lines before appending, so new keys sit flush at the
  // end instead of after stray empty lines.
  while (out.length > 0 && out[out.length - 1]!.trim() === "") {
    out.pop();
  }
  for (const [key, value] of Object.entries(entries)) {
    if (!seen.has(key)) {
      out.push(`${key}=${value}`);
    }
  }
  fs.writeFileSync(path, out.join("\n") + "\n", "utf-8");
  return { changed: keys };
}

export function loadUnitConfigs(options: LoadConfigOptions = {}): Record<UnitId, UnitConfig> {
  const units: UnitId[] = ["MELCHIOR", "BALTHASAR", "CASPER"];
  const result = {} as Record<UnitId, UnitConfig>;
  for (const unit of units) {
    result[unit] = loadUnitConfig(unit, options);
  }
  return result;
}
