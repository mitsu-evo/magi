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

export const SECRET_KEYS: Record<UnitId, string> = {
  MELCHIOR: "magi.melchior.apiKey",
  BALTHASAR: "magi.balthasar.apiKey",
  CASPER: "magi.casper.apiKey",
};

/**
 * Resolves per-unit config with the extension's precedence:
 *   settings.json (baseUrl/model/maxTokens) > SecretStorage (apiKey) >
 *   env vars + magi.envFile (via the core loader) > built-in defaults.
 * Throws one aggregated, user-actionable error when keys are missing.
 */
export async function resolveUnitConfigs(
  settings: SettingsReader,
  secrets: SecretReader | undefined,
): Promise<Record<UnitId, UnitConfig>> {
  const envFile = settings.get<string>("envFile");
  const missing: string[] = [];
  const result = {} as Record<UnitId, UnitConfig>;

  for (const unit of UNITS) {
    const lower = unit.toLowerCase();
    let fromEnv: UnitConfig | undefined;
    try {
      fromEnv = loadUnitConfig(unit, { envFile });
    } catch {
      fromEnv = undefined;
    }

    const secretKey = secrets ? await secrets.get(SECRET_KEYS[unit]) : undefined;
    const apiKey = secretKey ?? fromEnv?.apiKey;
    if (!apiKey) {
      missing.push(unit);
      continue;
    }

    const maxTokensSetting = settings.get<number>(`${lower}.maxTokens`);
    result[unit] = {
      apiKey,
      baseUrl:
        settings.get<string>(`${lower}.baseUrl`) ?? fromEnv?.baseUrl ?? DEFAULT_BASE_URL[unit],
      model: settings.get<string>(`${lower}.model`) ?? fromEnv?.model ?? DEFAULT_MODEL[unit],
      maxTokens: maxTokensSetting ?? fromEnv?.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
  }

  if (missing.length > 0) {
    throw new Error(
      `APIキーが未設定: ${missing.join(", ")}。` +
        `コマンド「MAGI: APIキーを設定」で登録するか、${envFile ?? "共有 .env.local"} に <UNIT>_API_KEY を記載してください。`,
    );
  }
  return result;
}
