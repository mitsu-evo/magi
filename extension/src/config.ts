import * as fs from "node:fs";
import { DEFAULT_BASE_URL, DEFAULT_MAX_TOKENS, DEFAULT_MODEL, loadUnitConfig } from "../../src/core/config.js";
import { UNITS } from "../../src/core/types.js";
import type { UnitConfig, UnitId } from "../../src/core/types.js";

/** Minimal readers so this module stays testable without the vscode API. */
export interface SettingsReader {
  get<T>(section: string): T | undefined;
}

export interface SecretReader {
  get(key: string): PromiseLike<string | undefined>;
}

export interface ResolveOptions {
  /** Non-intrusive diagnostics (OutputChannel) — key source per unit (finding #5). */
  log?: (line: string) => void;
  /** Resolve ${workspaceFolder} / relative envFile paths (finding #10). */
  resolvePath?: (p: string) => string;
  /** Named MCP profile from the MAGI window. Omit for the legacy/base config. */
  profile?: string;
}

export const SECRET_KEYS: Record<UnitId, string> = {
  MELCHIOR: "magi.melchior.apiKey",
  BALTHASAR: "magi.balthasar.apiKey",
  CASPER: "magi.casper.apiKey",
};

/** Normalises an endpoint URL for comparison (trailing slashes are noise). */
export function sameUrl(a: string | undefined, b: string | undefined): boolean {
  const norm = (value: string | undefined): string =>
    (value ?? "").trim().replace(/\/+$/, "");
  return Boolean(norm(a)) && norm(a) === norm(b);
}

/**
 * The single key/URL pairing rule used by both the deliberation path and the
 * sidebar's model-list fetch:
 *   1. settings.json key → settings.json URL (or the built-in default)
 *   2. .env.local key → .env.local URL
 *   3. SecretStorage key → the built-in URL only (it records no endpoint)
 *
 * Returning undefined means "no key may be sent to this URL"; the caller must
 * treat the unit as unconfigured rather than guessing.
 */
export function resolveApiKeyForUrl(input: {
  unit: UnitId;
  settingsKey?: string;
  settingsUrl?: string;
  secretKey?: string;
  envKey?: string;
  envUrl?: string;
}): { apiKey?: string; baseUrl: string } {
  const defaultUrl = DEFAULT_BASE_URL[input.unit];
  // An empty/whitespace URL is "not set", not a target: "" would otherwise
  // bypass the SecretStorage guard.
  const settingsUrl = input.settingsUrl?.trim() || undefined;
  const settingsKey = input.settingsKey?.trim();
  if (settingsKey) {
    return { apiKey: settingsKey, baseUrl: settingsUrl ?? defaultUrl };
  }
  if (input.secretKey && sameUrl(settingsUrl ?? defaultUrl, defaultUrl)) {
    return { apiKey: input.secretKey, baseUrl: defaultUrl };
  }
  if (input.envKey) {
    return { apiKey: input.envKey, baseUrl: input.envUrl?.trim() || defaultUrl };
  }
  return { baseUrl: settingsUrl ?? defaultUrl };
}

/**
 * Resolves per-unit config with the extension's precedence:
 *   settings.json (baseUrl/model/maxTokens) > SecretStorage (apiKey) >
 *   env vars + magi.envFile (via the core loader) > built-in defaults.
 * Throws one aggregated, user-actionable error when keys are missing.
 */
export async function resolveUnitConfigs(
  settings: SettingsReader,
  secrets: SecretReader | undefined,
  options: ResolveOptions = {},
): Promise<Record<UnitId, UnitConfig>> {
  let envFile = settings.get<string>("envFile");
  if (envFile && options.resolvePath) {
    envFile = options.resolvePath(envFile);
  }
  const envFileReadable = envFile ? fs.existsSync(envFile) : false;
  const missing: string[] = [];
  const result = {} as Record<UnitId, UnitConfig>;

  for (const unit of UNITS) {
    const lower = unit.toLowerCase();
    let fromEnv: UnitConfig | undefined;
    try {
      fromEnv = loadUnitConfig(unit, {
        envFile,
        ...(options.profile ? { profile: options.profile } : {}),
      });
    } catch {
      fromEnv = undefined;
    }

    const secretKey = secrets ? await secrets.get(SECRET_KEYS[unit]) : undefined;
    const settingsKey = settings.get<string>(`${lower}.apiKey`);
    const settingsUrl = settings.get<string>(`${lower}.baseUrl`);
    // One shared pairing rule (see resolveApiKeyForUrl): a key only ever goes
    // to a URL it belongs to. Refusing means "unit is unconfigured".
    const pairing = resolveApiKeyForUrl({
      unit,
      settingsKey,
      settingsUrl,
      secretKey,
      envKey: fromEnv?.apiKey,
      envUrl: fromEnv?.baseUrl,
    });
    const apiKey = pairing.apiKey;
    if (!apiKey) {
      missing.push(unit);
      continue;
    }

    const maxTokensSetting = settings.get<number>(`${lower}.maxTokens`);
    result[unit] = {
      apiKey,
      baseUrl: pairing.baseUrl,
      model: settings.get<string>(`${lower}.model`) ?? fromEnv?.model ?? DEFAULT_MODEL[unit],
      maxTokens: maxTokensSetting ?? fromEnv?.maxTokens ?? DEFAULT_MAX_TOKENS,
    };

    // Finding #5: make the effective key source visible without nagging the
    // user (OutputChannel only). A stale SecretStorage key silently winning
    // over an updated .env.local is the classic trap — now it is visible.
    options.log?.(
      `[config] ${unit}: key=${secretKey ? "SecretStorage" : fromEnv ? "env/.env.local" : settingsKey ? "settings.json" : "?"} ` +
        `model=${result[unit].model} maxTokens=${result[unit].maxTokens}`,
    );
  }

  if (missing.length > 0) {
    let message =
      `APIキーが未設定: ${missing.join(", ")}。` +
      `コマンド「MAGI: APIキーを設定」で登録するか、${envFile ?? "共有 .env.local"} に <UNIT>_API_KEY を記載してください。`;
    // Finding #10: a missing/unreadable envFile must not masquerade as
    // "keys are simply not configured".
    if (envFile && !envFileReadable) {
      message += `（注意: envFileが読めません: ${envFile}）`;
    }
    throw new Error(message);
  }
  return result;
}
