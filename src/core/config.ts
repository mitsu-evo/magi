import * as fs from "node:fs";
import * as nodePath from "node:path";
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
  /** Named overlay. Omit for the legacy, unprofiled configuration. */
  profile?: string;
}

export const PROFILE_NAME_PATTERN = "^[a-z][a-z0-9_]{0,31}$";
const PROFILE_NAME_RE = new RegExp(PROFILE_NAME_PATTERN);

type ConfigSourceOptions = Pick<LoadConfigOptions, "env" | "envFile">;

interface ConfigSources {
  env: Record<string, string | undefined>;
  fileValues?: Record<string, string>;
}

export type ConfigValueOrigin =
  | "profile_env"
  | "profile_file"
  | "base_env"
  | "base_file"
  | "default";

export interface UnitConfigOrigins {
  apiKey: ConfigValueOrigin;
  baseUrl: ConfigValueOrigin;
  model: ConfigValueOrigin;
  maxTokens: ConfigValueOrigin;
  jsonMode: ConfigValueOrigin;
}

export interface LoadedConfigSnapshot {
  /** Effective named profile; undefined means the legacy/base configuration. */
  profile?: string;
  configs: Record<UnitId, UnitConfig>;
  /** Where each effective field came from (values are never included). */
  origins: Record<UnitId, UnitConfigOrigins>;
}

export interface UnitConfigPreview {
  model: string;
  maxTokens: number;
  jsonMode: boolean;
  origins: UnitConfigOrigins;
}

export interface ProfileSummary {
  name: string;
  units?: Record<UnitId, Pick<UnitConfigPreview, "model" | "maxTokens" | "jsonMode">>;
  error?: string;
}

interface ResolvedField {
  value?: string;
  origin: ConfigValueOrigin;
}

function readField(sources: ConfigSources, baseKey: string, profileKey?: string): ResolvedField {
  if (profileKey) {
    if (sources.env[profileKey] !== undefined && sources.env[profileKey]!.trim() !== "") {
      return { value: sources.env[profileKey], origin: "profile_env" };
    }
    if (sources.fileValues?.[profileKey] !== undefined && sources.fileValues[profileKey]!.trim() !== "") {
      return { value: sources.fileValues[profileKey], origin: "profile_file" };
    }
  }
  if (sources.env[baseKey] !== undefined) {
    return { value: sources.env[baseKey], origin: "base_env" };
  }
  if (sources.fileValues?.[baseKey] !== undefined) {
    return { value: sources.fileValues[baseKey], origin: "base_file" };
  }
  return { origin: "default" };
}

function readProfileField(sources: ConfigSources, key: string): ResolvedField {
  if (sources.env[key] !== undefined && sources.env[key]!.trim() !== "") {
    return { value: sources.env[key], origin: "profile_env" };
  }
  if (sources.fileValues?.[key] !== undefined && sources.fileValues[key]!.trim() !== "") {
    return { value: sources.fileValues[key], origin: "profile_file" };
  }
  return { origin: "default" };
}

function withDefault(field: ResolvedField, fallback: string): { value: string; origin: ConfigValueOrigin } {
  return field.value === undefined || field.value === ""
    ? { value: fallback, origin: "default" }
    : { value: field.value, origin: field.origin };
}

/** Normalises endpoint identity for the profile credential-pair guard. */
export function normalizeEndpoint(url: string): string {
  try {
    const parsed = new URL(url.trim());
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    const userinfo =
      parsed.username || parsed.password ? `${parsed.username}:${parsed.password}@` : "";
    return `${parsed.protocol}//${userinfo}${parsed.host.toLowerCase()}${path}${parsed.search}`;
  } catch {
    return url.trim().replace(/\/+$/, "");
  }
}

/** Safe display form: no userinfo or query values. */
export function redactEndpoint(url: string): string {
  try {
    const parsed = new URL(url.trim());
    const auth = parsed.username || parsed.password ? "***@" : "";
    const query = parsed.search ? "?<redacted>" : "";
    return `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname}${query}`;
  } catch {
    return url.replace(/\/\/[^/@]*@/, "//***@").replace(/\?.*$/, "?<redacted>");
  }
}

function readConfigSources(options: ConfigSourceOptions): ConfigSources {
  const envFile = options.envFile ?? defaultEnvFile();
  const sources: ConfigSources = { env: options.env ?? process.env };
  if (fs.existsSync(envFile)) {
    sources.fileValues = {};
    loadEnvFileInto(sources.fileValues, envFile);
  }
  return sources;
}

function sourceValue(sources: ConfigSources, key: string): string | undefined {
  return sources.env[key] ?? sources.fileValues?.[key];
}

/** Validates the portable, case-unambiguous subset used in env var names. */
export function validateProfileName(profile: string): string {
  const normalized = profile.trim().toLowerCase();
  if (!PROFILE_NAME_RE.test(normalized)) {
    throw new Error(
      `invalid profile "${profile}". Use ${PROFILE_NAME_PATTERN} (letters, digits and underscores).`,
    );
  }
  return normalized;
}

/** Parses the explicit profile registry; profiles are never discovered from key prefixes. */
export function parseProfileList(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "") {
    return [];
  }
  const names = value.split(",").map((name) => validateProfileName(name));
  return [...new Set(names)];
}

export function profileConfigKey(profile: string, unit: UnitId, field: string): string {
  return `MAGI_PROFILE_${validateProfileName(profile).toUpperCase()}_${unit}_${field}`;
}

/** Raw MAGI_PROFILE text (no shape validation; used for repair diagnostics). */
export function rawDefaultProfile(options: ConfigSourceOptions = {}): string | undefined {
  const raw = sourceValue(readConfigSources(options), "MAGI_PROFILE");
  return raw === undefined || raw.trim() === "" ? undefined : raw.trim();
}

/** Shape-validated default name (not checked against the registry). */
export function configuredDefaultProfile(options: ConfigSourceOptions = {}): string | undefined {
  const raw = rawDefaultProfile(options);
  return raw === undefined ? undefined : validateProfileName(raw);
}

/** Every raw default from process env and the file (both can shadow each other). */
export function configuredDefaultProfiles(options: ConfigSourceOptions = {}): string[] {
  const sources = readConfigSources(options);
  const values = [sources.env.MAGI_PROFILE, sources.fileValues?.MAGI_PROFILE]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return [...new Set(values)];
}

function resolveProfileFromSources(profile: string | undefined, sources: ConfigSources): string | undefined {
  const selected = profile ?? sourceValue(sources, "MAGI_PROFILE");
  if (selected === undefined || (profile === undefined && selected.trim() === "")) {
    return undefined;
  }
  const normalized = validateProfileName(selected);
  const registered = parseProfileList(sourceValue(sources, "MAGI_PROFILES"));
  if (!registered.includes(normalized)) {
    throw new Error(`unknown profile "${normalized}". Register it in MAGI_PROFILES before use.`);
  }
  return normalized;
}

/** Resolves an explicit profile or MAGI_PROFILE, and enforces MAGI_PROFILES. */
export function resolveProfileName(
  profile?: string,
  options: ConfigSourceOptions = {},
): string | undefined {
  return resolveProfileFromSources(profile, readConfigSources(options));
}

export function listProfiles(options: ConfigSourceOptions = {}): string[] {
  const sources = readConfigSources(options);
  return parseProfileList(sourceValue(sources, "MAGI_PROFILES"));
}

interface ResolvedUnit {
  config: UnitConfig;
  origins: UnitConfigOrigins;
}

function resolveUnitFromSources(
  unit: UnitId,
  sources: ConfigSources,
  profile: string | undefined,
  options: LoadConfigOptions,
  requireApiKey: boolean,
): ResolvedUnit {
  const baseKey = (field: string): string => `${unit}_${field}`;
  const profileKey = (field: string): string | undefined =>
    profile ? profileConfigKey(profile, unit, field) : undefined;
  const profileOnly = (field: string): ResolvedField => {
    const key = profileKey(field);
    return key ? readProfileField(sources, key) : { origin: "default" };
  };

  const baseEndpointField = withDefault(
    readField(sources, baseKey("BASE_URL")),
    DEFAULT_BASE_URL[unit],
  );
  const baseUrlField = withDefault(
    readField(sources, baseKey("BASE_URL"), profileKey("BASE_URL")),
    DEFAULT_BASE_URL[unit],
  );
  const profileUrlField = profileOnly("BASE_URL");
  const profileKeyField = profileOnly("API_KEY");

  if (profile && profileUrlField.value !== undefined && profileKeyField.value === undefined) {
    if (normalizeEndpoint(profileUrlField.value) !== normalizeEndpoint(baseEndpointField.value)) {
      throw new Error(
        `${unit}: profile "${profile}" changes BASE_URL without a profile API_KEY. ` +
          `Set both ${profileConfigKey(profile, unit, "BASE_URL")} and ` +
          `${profileConfigKey(profile, unit, "API_KEY")}.`,
      );
    }
  }
  if (profile && profileKeyField.value !== undefined && profileUrlField.value === undefined) {
    throw new Error(
      `${unit}: profile "${profile}" sets API_KEY without a profile BASE_URL. ` +
        `Set both ${profileConfigKey(profile, unit, "BASE_URL")} and ` +
        `${profileConfigKey(profile, unit, "API_KEY")} to state the credential's destination explicitly.`,
    );
  }

  const apiKeyField = readField(sources, baseKey("API_KEY"), profileKey("API_KEY"));
  const apiKey = apiKeyField.value?.trim() ?? "";
  if (requireApiKey && !apiKey) {
    throw new Error(
      `${unit}: API key is not configured. Set ${unit}_API_KEY (env) or fill ${options.envFile ?? defaultEnvFile()}.`,
    );
  }

  const modelField = withDefault(readField(sources, baseKey("MODEL"), profileKey("MODEL")), DEFAULT_MODEL[unit]);
  const maxTokensField = readField(sources, baseKey("MAX_TOKENS"), profileKey("MAX_TOKENS"));
  const maxTokensFromEnv = Number(maxTokensField.value);
  const fallbackTokens = DEFAULT_MAX_TOKENS_BY_UNIT[unit];
  const maxTokens =
    options.maxTokens?.[unit] ??
    (Number.isFinite(maxTokensFromEnv) && maxTokensFromEnv > 0 ? maxTokensFromEnv : fallbackTokens);
  const jsonField = withDefault(
    readField(sources, baseKey("JSON_MODE"), profileKey("JSON_MODE")),
    "true",
  );
  const jsonFlag = jsonField.value.toLowerCase();
  const jsonMode = jsonFlag !== "false" && jsonFlag !== "0" && jsonFlag !== "no";

  return {
    config: {
      baseUrl: baseUrlField.value,
      apiKey,
      model: modelField.value,
      maxTokens: clampMaxTokens(unit, modelField.value, maxTokens),
      jsonMode,
    },
    origins: {
      apiKey: apiKeyField.origin,
      baseUrl: baseUrlField.origin,
      model: modelField.origin,
      maxTokens:
        Number.isFinite(maxTokensFromEnv) && maxTokensFromEnv > 0
          ? maxTokensField.origin
          : "default",
      jsonMode: jsonField.origin,
    },
  };
}

function collectSnapshot(sources: ConfigSources, profile: string | undefined, options: LoadConfigOptions): LoadedConfigSnapshot {
  const configs = {} as Record<UnitId, UnitConfig>;
  const origins = {} as Record<UnitId, UnitConfigOrigins>;
  for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"] as const) {
    const resolved = resolveUnitFromSources(unit, sources, profile, options, true);
    configs[unit] = resolved.config;
    origins[unit] = resolved.origins;
  }
  return { ...(profile ? { profile } : {}), configs, origins };
}

/**
 * Loads one consistent view of the config file. The optional `useDefault`
 * flag is for the MCP server: it applies MAGI_PROFILE. Direct core callers and
 * the VS Code extension keep the historical unprofiled behaviour by default.
 */
export function loadConfigSnapshot(
  options: LoadConfigOptions = {},
  useDefault = false,
): LoadedConfigSnapshot {
  const sources = readConfigSources({ env: options.env, envFile: options.envFile });
  const profile =
    options.profile !== undefined
      ? resolveProfileFromSources(options.profile, sources)
      : useDefault
        ? resolveProfileFromSources(undefined, sources)
        : undefined;
  return collectSnapshot(sources, profile, options);
}

/**
 * Per-unit config resolution with the same precedence as server.py:
 * real env vars first, then the .env.local file fills the gaps.
 * Raises with server.py's message when an API key is missing.
 */
export function loadUnitConfig(unit: UnitId, options: LoadConfigOptions = {}): UnitConfig {
  const sources = readConfigSources({ env: options.env, envFile: options.envFile });
  const profile =
    options.profile === undefined ? undefined : resolveProfileFromSources(options.profile, sources);
  return resolveUnitFromSources(unit, sources, profile, options, true).config;
}

/** Non-secret values plus provenance for operator diagnostics. */
export function inspectUnitConfig(unit: UnitId, options: LoadConfigOptions = {}): UnitConfigPreview {
  const sources = readConfigSources({ env: options.env, envFile: options.envFile });
  const profile =
    options.profile === undefined ? undefined : resolveProfileFromSources(options.profile, sources);
  const resolved = resolveUnitFromSources(unit, sources, profile, options, false);
  return {
    model: resolved.config.model,
    maxTokens: resolved.config.maxTokens,
    jsonMode: Boolean(resolved.config.jsonMode),
    origins: resolved.origins,
  };
}

/** Model/budget summary for every registered profile; never exposes keys or URLs. */
export function summarizeProfiles(options: ConfigSourceOptions = {}): ProfileSummary[] {
  const sources = readConfigSources(options);
  let names: string[];
  try {
    names = parseProfileList(sourceValue(sources, "MAGI_PROFILES"));
  } catch (error) {
    return [
      {
        name: "<invalid MAGI_PROFILES>",
        error: error instanceof Error ? error.message : String(error),
      },
    ];
  }
  return names.map((name) => {
    try {
      const profile = resolveProfileFromSources(name, sources);
      const units = {} as Record<UnitId, Pick<UnitConfigPreview, "model" | "maxTokens" | "jsonMode">>;
      for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"] as const) {
        const resolved = resolveUnitFromSources(unit, sources, profile, options, false);
        units[unit] = {
          model: resolved.config.model,
          maxTokens: resolved.config.maxTokens,
          jsonMode: Boolean(resolved.config.jsonMode),
        };
      }
      return { name, units };
    } catch (error) {
      return { name, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

function cleanupStaleEnvTemps(target: string): void {
  const dir = nodePath.dirname(target);
  const prefix = `${nodePath.basename(target)}.magi-`;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith(".tmp")) {
        continue;
      }
      const candidate = nodePath.join(dir, entry.name);
      try {
        if (Date.now() - fs.statSync(candidate).mtimeMs > 60 * 60 * 1000) {
          fs.unlinkSync(candidate);
        }
      } catch {
        // Another process may have cleaned it already.
      }
    }
  } catch {
    // Directory cleanup is best-effort only.
  }
}

function resolveWriteTarget(path: string): { target: string; stat?: fs.Stats } {
  let target = path;
  let stat: fs.Stats | undefined;
  try {
    const linkStat = fs.lstatSync(path);
    if (linkStat.isSymbolicLink()) {
      // Replace the link target, not the link itself. This preserves dotfile
      // managers and avoids leaving a second copy of secrets at the old path.
      target = fs.realpathSync(path);
    }
    stat = fs.statSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return { target, stat };
}

type EnvLine = { text: string; encoding: "latin1" | "utf8" };

/**
 * Read .env.local without assuming UTF-8. Untouched lines are kept as the
 * original bytes (latin1 round-trip) so CP932/Shift-JIS comments survive a
 * config write; only the KEY=VALUE lines we change are written as UTF-8.
 */
function readEnvLines(path: string): { lines: EnvLine[]; eol: string; bom: boolean } {
  if (!fs.existsSync(path)) {
    return { lines: [], eol: "\n", bom: false };
  }
  const buf = fs.readFileSync(path);
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  const body = bom ? buf.subarray(3) : buf;
  const raw = body.toString("latin1");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r\n|\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return {
    lines: lines.map((text) => ({ text, encoding: "latin1" })),
    eol,
    bom,
  };
}

function serializeEnvLines(lines: EnvLine[], eol: string, bom: boolean): Buffer {
  const parts: Buffer[] = [];
  if (bom) {
    parts.push(Buffer.from([0xef, 0xbb, 0xbf]));
  }
  lines.forEach((line, index) => {
    if (index > 0) {
      parts.push(Buffer.from(eol, "latin1"));
    }
    parts.push(Buffer.from(line.text, line.encoding));
  });
  if (lines.length > 0) {
    parts.push(Buffer.from(eol, "latin1"));
  }
  return Buffer.concat(parts);
}

function atomicWriteEnvFile(path: string, data: Buffer): void {
  const { target, stat } = resolveWriteTarget(path);

  cleanupStaleEnvTemps(target);
  const temp = nodePath.join(
    nodePath.dirname(target),
    `${nodePath.basename(target)}.magi-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`,
  );
  let fd: number | undefined;
  try {
    // Create the secret-bearing temporary file as owner-only from the start.
    fd = fs.openSync(temp, "wx", 0o600);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    if (stat) {
      try {
        fs.chmodSync(temp, stat.mode & 0o7777);
      } catch {
        // Best effort on platforms where chmod is restricted.
      }
      try {
        fs.chownSync(temp, stat.uid, stat.gid);
      } catch {
        // Non-root processes cannot generally preserve ownership.
      }
    }
    fs.renameSync(temp, target);
    try {
      const dirFd = fs.openSync(nodePath.dirname(target), "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is not available on every platform.
    }
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors; the original failure is more useful.
      }
    }
    try {
      if (fs.existsSync(temp)) {
        fs.unlinkSync(temp);
      }
    } catch {
      // Best-effort cleanup; the original error is the useful one.
    }
  }
}

function envFileKeys(path: string): Set<string> {
  const keys = new Set<string>();
  if (!fs.existsSync(path)) {
    return keys;
  }
  const buf = fs.readFileSync(path);
  const body =
    buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
      ? buf.subarray(3)
      : buf;
  for (const line of body.toString("latin1").split(/\r\n|\n|\r/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) {
      keys.add(match[1]!);
    }
  }
  return keys;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function withEnvFileLock<T>(path: string, run: () => T): T {
  // Lock the real file, not one alias, so raw-path and symlink-path writers
  // cannot enter the read-modify-write section against the same target at once.
  const lock = `${resolveWriteTarget(path).target}.magi.lock`;
  let fd: number | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fd = fs.openSync(lock, "wx", 0o600);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      try {
        const age = Date.now() - fs.statSync(lock).mtimeMs;
        if (age > 30_000) {
          const rawPid = fs.readFileSync(lock, "utf-8").trim();
          const pid = Number(rawPid);
          if (!Number.isInteger(pid) || pid <= 0 || !processIsAlive(pid)) {
            fs.unlinkSync(lock);
            continue;
          }
        }
      } catch {
        continue;
      }
      if (attempt < 4) {
        sleepSync(50);
      }
    }
  }
  if (fd === undefined) {
    throw new Error("config file is locked by another writer; retry the operation");
  }
  try {
    fs.writeFileSync(fd, `${process.pid}\n`, "utf-8");
    return run();
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close errors.
    }
    try {
      fs.unlinkSync(lock);
    } catch {
      // A stale lock is cleaned up by the next writer.
    }
  }
}

/**
 * Updates specific KEY=VALUE entries in a .env file while preserving every
 * other line (comments, ordering, blank lines, and the original byte encoding
 * of untouched lines). Missing keys are appended.
 *
 * API keys are rejected on purpose: they must not travel through model
 * context. Point users at the VS Code extension's SecretStorage import (the
 * only secret-bearing path) instead.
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
  const injected = keys.filter((key) => /[\r\n]/.test(entries[key]!));
  if (injected.length > 0) {
    throw new Error(`refusing to write newline-containing value(s): ${injected.join(", ")}`);
  }
  // Only _API_KEY is a secret here. Careful: a substring check for "TOKEN"
  // would also reject *_MAX_TOKENS, which is not sensitive.
  const secretKeys = keys.filter((key) => key.endsWith("_API_KEY"));
  if (secretKeys.length > 0) {
    throw new Error(
      `refusing to write secret key(s) via this path: ${secretKeys.join(", ")}. ` +
        "Use the VS Code extension's SecretStorage import for secret values.",
    );
  }

  return withEnvFileLock(path, () => {
    const { lines, eol, bom } = readEnvLines(path);
    const seen = new Set<string>();
    const changed = new Set<string>();
    const out: EnvLine[] = [];

    for (const line of lines) {
      const match = line.text.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (match && entries[match[1]!] !== undefined) {
        const key = match[1]!;
        if (match[2] !== entries[key]) {
          changed.add(key);
        }
        out.push({ text: `${key}=${entries[key]}`, encoding: "utf8" });
        seen.add(key);
      } else {
        out.push(line);
      }
    }
    // Drop trailing blank lines before appending, so new keys sit flush at the
    // end instead of after stray empty lines.
    while (out.length > 0 && out[out.length - 1]!.text.trim() === "") {
      out.pop();
    }
    for (const [key, value] of Object.entries(entries)) {
      if (!seen.has(key)) {
        out.push({ text: `${key}=${value}`, encoding: "utf8" });
        changed.add(key);
      }
    }
    if (changed.size === 0) {
      return { changed: [] };
    }
    atomicWriteEnvFile(path, serializeEnvLines(out, eol, bom));
    return { changed: keys.filter((key) => changed.has(key)) };
  });
}

/** Removes keys while preserving every unrelated line, comment and blank line. */
export function removeEnvFileKeys(path: string, keys: string[]): { removed: string[] } {
  if (keys.length === 0) {
    return { removed: [] };
  }
  const invalidKeys = keys.filter((key) => !/^[A-Z][A-Z0-9_]*$/.test(key));
  if (invalidKeys.length > 0) {
    throw new Error(`invalid key name(s): ${invalidKeys.join(", ")}`);
  }
  // Removing a secret never exposes its value, so deletion is allowed. Only
  // writing secret material through the model context is forbidden.
  if (!fs.existsSync(path)) {
    return { removed: [] };
  }
  return withEnvFileLock(path, () => {
    const existing = envFileKeys(path);
    const removed = keys.filter((key) => existing.has(key));
    if (removed.length === 0) {
      return { removed: [] };
    }
    const targets = new Set(removed);
    const { lines, eol, bom } = readEnvLines(path);
    const out = lines.filter((line) => {
      const match = line.text.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      return !(match && targets.has(match[1]!));
    });
    while (out.length > 0 && out[out.length - 1]!.text.trim() === "") {
      out.pop();
    }
    atomicWriteEnvFile(path, serializeEnvLines(out, eol, bom));
    return { removed };
  });
}

export function loadUnitConfigs(options: LoadConfigOptions = {}): Record<UnitId, UnitConfig> {
  return loadConfigSnapshot(options, false).configs;
}
