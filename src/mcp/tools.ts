/**
 * Transport-independent MCP tool handlers.
 *
 * This module knows nothing about stdio vs HTTP. It only maps MCP arguments
 * onto the shared core (`src/core/engine.ts`) and shapes the reply as MCP
 * content. Keeping the mapping here means the two transports stay thin and
 * the tool contract can be tested without starting a server.
 *
 * Clean-room implementation: the tool names and argument shapes were chosen
 * for this project. Return payloads are the core's own JSON so that the VS
 * Code extension and the MCP server report identical structures.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { UnitConfig, UnitId } from "../core/types.js";
import { UNITS } from "../core/types.js";
import { magiConsult, magiPlan, magiReview, magiVeto } from "../core/engine.js";
import type { MagiCallOptions } from "../core/engine.js";
import { live } from "../core/live.js";
import { compressSubject } from "../core/compress.js";
import {
  configuredDefaultProfile,
  configuredDefaultProfiles,
  defaultEnvFile,
  listProfiles,
  parseProfileList,
  PROFILE_NAME_PATTERN,
  profileConfigKey,
  rawDefaultProfile,
  redactEndpoint,
  removeEnvFileKeys,
  resolveProfileName,
  summarizeProfiles,
  updateEnvFileKeys,
  validateProfileName,
} from "../core/config.js";
import type { ProfileSummary, UnitConfigOrigins } from "../core/config.js";
import { SNIPPET_TARGETS, httpUrl, mcpSnippet } from "../core/snippets.js";
import type { SnippetTarget } from "../core/snippets.js";
import * as nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { MAGI_SERVER_ICONS } from "./icons.js";

export const SERVER_NAME = "magi";
export const SERVER_VERSION = "1.0.0";

/**
 * Input ceilings (finding #2): an unbounded topic/subject would inflate
 * memory, JSON parsing, upstream token cost and latency all at once.
 * These limits keep a single call within a predictable budget; larger
 * subjects should be compressed or split by the caller.
 */
export const MAX_TOPIC_CHARS = 8_000;
export const MAX_SUBJECT_CHARS = 60_000;
export const MAX_CONTEXT_CHARS = 20_000;

/** Regexes matching provider error text that might carry a credential. */
const BEARER_PATTERN = /Bearer\s+\S+/gi;

export interface ToolServerOptions {
  /** Resolves unit configs lazily so a config error is reported per call. */
  loadConfigs: (profile?: string) => Promise<Record<UnitId, UnitConfig>>;
  /** Per-call timeout applied to every unit. */
  timeoutMs?: number;
  /** Mutating magi_config actions are disabled by default on shared HTTP. */
  allowConfigWrite?: boolean;
  /**
   * Config runtime for the `magi_config` tool: invalidates the server's
   * cached configs after a change. Optional; without it show still works
   * but set/reload report that they are unavailable.
   */
  configRuntime?: {
    reload: () => void;
    /** Path of the .env file the server reads; shown to the operator. */
    envFilePath: string;
    listProfiles?: () => string[];
    resolveProfile?: (profile?: string) => string | undefined;
    defaultProfile?: () => string | undefined;
    rawDefaultProfile?: () => string | undefined;
    defaultProfiles?: () => string[];
    loadBaseConfigs?: () => Promise<Record<UnitId, UnitConfig>>;
    origins?: (profile?: string) => Record<UnitId, UnitConfigOrigins>;
    baseOrigins?: () => Record<UnitId, UnitConfigOrigins>;
    profileSummaries?: () => ProfileSummary[];
    env?: () => Record<string, string | undefined>;
  };
}

const profileSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(new RegExp(PROFILE_NAME_PATTERN))
  .describe("使用する設定プロファイル。省略時は MAGI_PROFILE、未設定なら従来設定。");

function availableProfiles(options: ToolServerOptions): string[] {
  const runtime = options.configRuntime;
  if (runtime?.listProfiles) {
    return runtime.listProfiles();
  }
  return runtime ? listProfiles({ envFile: runtime.envFilePath }) : [];
}

function selectedProfile(options: ToolServerOptions, profile?: string): string | undefined {
  const runtime = options.configRuntime;
  if (runtime?.resolveProfile) {
    return runtime.resolveProfile(profile);
  }
  if (runtime) {
    return resolveProfileName(profile, { envFile: runtime.envFilePath });
  }
  return profile === undefined ? undefined : validateProfileName(profile);
}

function defaultProfileName(options: ToolServerOptions): string | undefined {
  const runtime = options.configRuntime;
  if (runtime?.defaultProfile) {
    return runtime.defaultProfile();
  }
  return runtime ? configuredDefaultProfile({ envFile: runtime.envFilePath }) : undefined;
}

function rawDefaultProfileName(options: ToolServerOptions): string | undefined {
  const runtime = options.configRuntime;
  if (runtime?.rawDefaultProfile) {
    return runtime.rawDefaultProfile();
  }
  return runtime ? rawDefaultProfile({ envFile: runtime.envFilePath }) : undefined;
}

function allDefaultProfileNames(options: ToolServerOptions): string[] {
  const runtime = options.configRuntime;
  if (runtime?.defaultProfiles) {
    return runtime.defaultProfiles();
  }
  return runtime ? configuredDefaultProfiles({ envFile: runtime.envFilePath }) : [];
}

function profileError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function profileMetadata(
  options: ToolServerOptions,
  profile?: string,
  tolerant = false,
): {
  profile: string;
  defaultProfile: string;
  availableProfiles: string[];
  defaultProfileError?: string;
  profileError?: string;
  registryError?: string;
} {
  let active: string | undefined;
  let activeError: string | undefined;
  try {
    active = selectedProfile(options, profile);
  } catch (error) {
    if (!tolerant) {
      throw error;
    }
    activeError = profileError(error);
  }

  let rawDefault: string | undefined;
  let defaultError: string | undefined;
  try {
    rawDefault = rawDefaultProfileName(options);
    if (rawDefault && profile === undefined) {
      selectedProfile(options);
    }
  } catch (error) {
    defaultError = profileError(error);
    if (!tolerant) {
      throw error;
    }
  }

  let available: string[] = [];
  let registryError: string | undefined;
  try {
    available = availableProfiles(options);
  } catch (error) {
    if (!tolerant) {
      throw error;
    }
    registryError = profileError(error);
  }

  return {
    profile: active ?? (tolerant && rawDefault ? "unresolved" : "legacy"),
    defaultProfile: rawDefault ?? "legacy",
    availableProfiles: available,
    ...(defaultError ? { defaultProfileError: defaultError } : {}),
    ...(activeError ? { profileError: activeError } : {}),
    ...(registryError ? { registryError } : {}),
  };
}

function requiredRuntime(options: ToolServerOptions) {
  const runtime = options.configRuntime;
  if (!runtime) {
    throw new Error("config runtime is not available in this invocation");
  }
  return runtime;
}

/** Refuse silent fallback when an embedding loader cannot select profiles. */
async function loadConfigsForProfile(
  options: ToolServerOptions,
  profile?: string,
): Promise<Record<UnitId, UnitConfig>> {
  if (!profile) {
    return options.loadConfigs();
  }
  const runtime = options.configRuntime;
  if (!runtime?.resolveProfile) {
    throw new Error("config runtime does not support named profiles");
  }
  const resolved = runtime.resolveProfile(profile);
  return options.loadConfigs(resolved);
}

function configOrigins(
  options: ToolServerOptions,
  profile?: string,
  base = false,
): { origins?: Record<UnitId, UnitConfigOrigins>; error?: string } {
  try {
    const runtime = options.configRuntime;
    return {
      origins: base ? runtime?.baseOrigins?.() : runtime?.origins?.(profile),
    };
  } catch (error) {
    return { error: profileError(error) };
  }
}

function textResult(payload: unknown) {
  return {
    // Compact JSON: pretty-printing doubled peak memory on large reviews
    // (finding: memory) and slows the response down for no benefit.
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
  };
}

/**
 * Client-facing errors are generic by design (finding #5). Provider and SDK
 * messages can embed API keys, prompt text or internal paths, so only the
 * error class is surfaced; the detail goes to the redacted server log.
 */
function errorResult(error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  const isConfig = /API key is not configured/i.test(detail);
  const isUsage =
    /refusing to write|not configurable|MAX_TOKENS must|JSON_MODE must|set requires|config runtime|invalid profile|unknown profile|profile BASE_URL|changes BASE_URL without|sets API_KEY without|MAGI_PROFILES must retain|MAGI_PROFILE before|MAGI_PROFILE has an invalid name|config writes are disabled|does not support named profiles|shadows \.env\.local|cannot target a profile|target is only valid|newline-containing value|locked by another writer|invalid key name|refusing to write secret key/i.test(detail);
  const code = isConfig ? "config_error" : isUsage ? "invalid_arguments" : "upstream_error";
  const message = isConfig
    ? "APIキーが未設定です。MAGI: APIキーを設定 を実行してください。"
    : isUsage
      ? detail
      : "MAGIの呼び出しに失敗しました。詳細はサーバーログを確認してください。";
  process.stderr.write(`[magi] tool error (${code}): ${detail.replace(BEARER_PATTERN, "Bearer ***").slice(0, 200)}\n`);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: code, message }) }],
  };
}

/**
 * Registers the four deliberation tools on a fresh McpServer.
 * Returns the server so callers can connect any transport.
 */
export function createMagiServer(options: ToolServerOptions): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    title: "MAGI",
    icons: MAGI_SERVER_ICONS,
  });

  /** Call options that mirror every unit transition into the live store. */
  const liveOptions = (mode: "consult" | "plan" | "review" | "veto", subject: string, sessionId?: string) => {
    return async <T>(
      configs: Record<UnitId, UnitConfig>,
      run: (opts: MagiCallOptions) => Promise<T>,
      participants?: UnitId[],
    ): Promise<T> => {
      const session = sessionId?.trim() || live.newSessionId();
      const models = Object.fromEntries(UNITS.map((unit) => [unit, configs[unit].model])) as Record<
        UnitId,
        string
      >;
      live.begin(session, mode, subject, models, participants);
      const opts: MagiCallOptions = {
        timeoutMs: options.timeoutMs,
        participants,
        onUnit: (unit, state) => live.updateUnit(session, unit, state),
        onSynthesis: (state) => live.setSynthesis(session, state),
      };
      try {
        const result = await run(opts);
        live.finish(session);
        return result;
      } catch (error) {
        live.setError(session, error instanceof Error ? error.message : String(error));
        live.finish(session);
        throw error;
      }
    };
  };

  server.registerTool(
    "magi_consult",
    {
      title: "MAGI consult (deliberate a question)",
      description:
        "三席に同じ相談を投げ、統合した結論・一致点・割れた点を返す。採決はしない。" +
        "設計判断や方針の確認向け。",
      inputSchema: {
        topic: z
          .string()
          .max(MAX_TOPIC_CHARS)
          .describe("相談したい内容。判定できる具体性で書く（8000文字まで）。"),
        context: z
          .string()
          .max(MAX_CONTEXT_CHARS)
          .optional()
          .describe("前提・制約・関係するコードの要約（20000文字まで）。"),
        sessionId: z
          .string()
          .max(64)
          .optional()
          .describe("ライブ表示のセッションID（省略時は自動採番）。並列実行時に区別するために使う。"),
        profile: profileSchema.optional(),
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ topic, context, sessionId, participants, profile }) => {
      try {
        const configs = await loadConfigsForProfile(options, profile);
        const withLive = liveOptions("consult", topic, sessionId);
        return textResult(
          await withLive(configs, (opts) => magiConsult(configs, topic, context ?? "", opts), participants),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "magi_plan",
    {
      title: "MAGI plan (propose alternative plans)",
      description:
        "三席がそれぞれ別の切り口で案を作り、A/B/Cとして返す。実装方針の選択肢出し向け。",
      inputSchema: {
        topic: z
          .string()
          .max(MAX_TOPIC_CHARS)
          .describe("達成したい目標・解きたい課題（8000文字まで）。"),
        context: z
          .string()
          .max(MAX_CONTEXT_CHARS)
          .optional()
          .describe("既存コードや制約の要約（20000文字まで）。"),
        sessionId: z.string().max(64).optional().describe("ライブ表示のセッションID（省略時は自動採番）。"),
        profile: profileSchema.optional(),
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ topic, context, sessionId, participants, profile }) => {
      try {
        const configs = await loadConfigsForProfile(options, profile);
        const withLive = liveOptions("plan", topic, sessionId);
        return textResult(
          await withLive(configs, (opts) => magiPlan(configs, topic, context ?? "", opts), participants),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "magi_review",
    {
      title: "MAGI review (three-perspective audit)",
      description:
        "同じ対象を三席が別視点で査定し、指摘を重要度つきでまとめて返す。コード・diff・設計向け。",
      inputSchema: {
        subject: z
          .string()
          .max(MAX_SUBJECT_CHARS)
          .describe("査定対象。コード本体・diff・設計の要約（60000文字まで）。"),
        focus: z.string().max(2_000).optional().describe("特に見てほしい観点。"),
        sessionId: z.string().max(64).optional().describe("ライブ表示のセッションID（省略時は自動採番）。"),
        profile: profileSchema.optional(),
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ subject, focus, sessionId, participants, profile }) => {
      try {
        const configs = await loadConfigsForProfile(options, profile);
        // Oversized subjects starve the reasoning budget (measured), so they
        // are compressed automatically instead of failing.
        const compressed = compressSubject(subject);
        const withLive = liveOptions("review", "(review)", sessionId);
        return textResult(
          await withLive(configs, (opts) => magiReview(configs, compressed, focus ?? "", opts), participants),
        );
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "magi_veto",
    {
      title: "MAGI veto (pre-flight gate for destructive actions)",
      description:
        "破壊的・取り消せない操作の直前にだけ使う。三席が賛否を投じ、第二席の反対は単独で確定する。",
      inputSchema: {
        action: z.string().max(MAX_TOPIC_CHARS).describe("実行しようとしている操作。"),
        context: z
          .string()
          .max(MAX_CONTEXT_CHARS)
          .optional()
          .describe("対象範囲・影響・取り消し可否。"),
        sessionId: z.string().max(64).optional().describe("ライブ表示のセッションID（省略時は自動採番）。"),
        profile: profileSchema.optional(),
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ action, context, sessionId, participants, profile }) => {
      try {
        const configs = await loadConfigsForProfile(options, profile);
        const session = sessionId?.trim() || live.newSessionId();
        const withLive = liveOptions("veto", action, session);
        const result = await withLive(
          configs,
          (opts) => magiVeto(configs, action, context ?? "", opts),
          participants,
        );
        live.setVerdict(session, result.verdict);
        return textResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "magi_live",
    {
      title: "MAGI live status (deliberation progress of all sessions)",
      description:
        "審議の進行状況を返す。並列実行中の全セッション（最大12件、古い順）を返す。" +
        "unitsは各ユニットの状態(running|done|error|skipped)、consultはsynthesis(統合)、" +
        "vetoはverdict(判定)を含む。sessionId引数で1件に絞れる。実行中にポーリングして進捗表示に使える。",
      inputSchema: {
        sessionId: z.string().max(64).optional().describe("特定セッションのみ取得する場合に指定。"),
      },
    },
    async ({ sessionId }) => {
      if (sessionId) {
        return textResult(live.get(sessionId) ?? { idle: true, sessionId });
      }
      return textResult({ sessions: live.snapshots() });
    },
  );

  registerConfigTool(server, options);

  return server;
}

/**
 * Operator-facing settings tool: show the effective (masked) configuration,
 * change non-secret values in the .env file, and reload the server cache so
 * changes take effect without restarting the client.
 */
function registerConfigTool(server: McpServer, options: ToolServerOptions): void {
  const ALLOWED_KEY =
    /^(?:(?:MELCHIOR|BALTHASAR|CASPER)_(?:MODEL|BASE_URL|MAX_TOKENS|JSON_MODE|API_KEY)|MAGI_ENV_FILE|MAGI_PROFILE|MAGI_PROFILES)$/;
  function describeConfig(
    configs: Record<UnitId, UnitConfig>,
    origins?: Record<UnitId, UnitConfigOrigins>,
  ) {
    return {
      units: Object.fromEntries(
        Object.entries(configs).map(([unit, config]) => {
          const typedUnit = unit as UnitId;
          return [
            unit,
            {
              model: config.model,
              baseUrl: redactEndpoint(config.baseUrl),
              maxTokens: config.maxTokens,
              jsonMode: Boolean(config.jsonMode),
              apiKey: "configured",
              ...(origins
                ? {
                    sources: {
                      model: origins[typedUnit].model,
                      baseUrl: origins[typedUnit].baseUrl,
                      maxTokens: origins[typedUnit].maxTokens,
                      jsonMode: origins[typedUnit].jsonMode,
                      apiKey: origins[typedUnit].apiKey,
                    },
                  }
                : {}),
            },
          ];
        }),
      ),
    };
  }

  server.registerTool(
    "magi_config",
    {
      title: "MAGI config (profiles / show / set / reload)",
      description:
        "常用: show（実効設定と由来）。一覧: profiles。変更: set。導入設定: snippet。" +
        "set は既定で現在の既定プロファイルへ書き、基底は target:\"base\"。value:\"\" はキー削除、" +
        "MAGI_PROFILE はレガシー復帰。APIキーの値は書き込めないが、value:\"\" で安全に削除できる。" +
        "プロファイルの URL/APIキー対は .env.local で直接設定する。HTTPは既定で読み取り専用。",
      inputSchema: {
        action: z
          .enum(["profiles", "show", "set", "reload", "snippet"])
          .describe("profiles=一覧 / show=表示 / set=変更 / reload=再読み込み / snippet=導入用設定の生成"),
        profile: profileSchema.optional(),
        target: z
          .enum(["active", "base"])
          .optional()
          .describe(
            "setの書き込み先。active=既定プロファイル（無ければ基底）、base=従来の基底設定。" +
              "profile指定時は省略可。",
          ),
        key: z
          .string()
          .max(64)
          .optional()
          .describe(
            'set用: 例 "MELCHIOR_MODEL", "BALTHASAR_JSON_MODE", "CASPER_MAX_TOKENS"。' +
              'snippet用: 貼り付け先 (opencode | claude-desktop | claude-code | codex | http-url)',
          ),
        value: z
          .string()
          .max(2000)
          .optional()
          .describe(
            "set用の新しい値。空文字はキー削除（MAGI_PROFILEならレガシーへ戻す）。" +
              "snippet用: トランスポート (stdio | http)。",
          ),
      },
    },
    async ({ action, key, value, profile, target }) => {
      try {
        const runtime = options.configRuntime;
        const canWrite = options.allowConfigWrite === true;

        if (action === "profiles") {
          const summaries =
            runtime?.profileSummaries?.() ??
            (runtime ? summarizeProfiles({ envFile: runtime.envFilePath }) : []);
          return textResult({
            ...profileMetadata(options, undefined, true),
            profiles: summaries,
            note: "profilesにはAPIキーとBASE_URLを含めず、モデル・MAX_TOKENS・JSON_MODEだけを表示します。",
          });
        }

        if (action === "set" || action === "reload") {
          if (!canWrite) {
            return errorResult(
              new Error(
                "config writes are disabled on this transport; use stdio or start HTTP with --allow-config-write",
              ),
            );
          }
        }

        if (action === "set") {
          if (!runtime) {
            return errorResult(new Error("config runtime is not available in this invocation"));
          }
          if (!key || value === undefined) {
            return errorResult(new Error('set requires "key" and "value"'));
          }
          const normalized = key.trim().toUpperCase();
          if (normalized.endsWith("_API_KEY") && value !== "") {
            return errorResult(
              new Error(
                `refusing to write secret key "${normalized}" via model context. ` +
                  "Use value:\"\" to delete it, or set the value with the VS Code extension's SecretStorage import.",
              ),
            );
          }
          if (!ALLOWED_KEY.test(normalized)) {
            return errorResult(
              new Error(
                `key "${key}" is not configurable here. Allowed: <UNIT>_MODEL, <UNIT>_BASE_URL, ` +
                  "<UNIT>_MAX_TOKENS, <UNIT>_JSON_MODE, <UNIT>_API_KEY (delete only), " +
                  "MAGI_ENV_FILE, MAGI_PROFILE, MAGI_PROFILES.",
              ),
            );
          }

          const isGlobalKey =
            normalized === "MAGI_ENV_FILE" ||
            normalized === "MAGI_PROFILE" ||
            normalized === "MAGI_PROFILES";
          if (isGlobalKey && profile) {
            return errorResult(
              new Error(`${normalized} is global and cannot target a profile; omit "profile" for this key`),
            );
          }
          if (target === "base" && profile) {
            return errorResult(new Error('target:"base" and "profile" cannot be used together'));
          }
          if (isGlobalKey && target !== undefined) {
            return errorResult(new Error(`target is only valid for <UNIT>_* settings, not ${normalized}`));
          }

          const unitKey = normalized.match(
            /^(MELCHIOR|BALTHASAR|CASPER)_(MODEL|BASE_URL|MAX_TOKENS|JSON_MODE|API_KEY)$/,
          );
          let writeProfile: string | undefined;
          if (unitKey) {
            if (profile) {
              writeProfile = selectedProfile(options, profile);
            } else if (target !== "base") {
              // Default to the active profile so `set` matches `show`.
              writeProfile = selectedProfile(options);
            }
          }
          if (writeProfile && normalized.endsWith("_BASE_URL") && value !== "") {
            const unit = unitKey![1] as UnitId;
            const urlKey = profileConfigKey(writeProfile, unit, "BASE_URL");
            const keyKey = profileConfigKey(writeProfile, unit, "API_KEY");
            return errorResult(
              new Error(
                "profile BASE_URL is not configurable here; add this pair with the VS Code SecretStorage import (or .env.local for the secret value):\n" +
                  `${urlKey}=https://provider.example/v1\n${keyKey}=<your-api-key>`,
              ),
            );
          }
          if (value !== "" && normalized.endsWith("_MAX_TOKENS")) {
            const parsed = Number(value);
            if (!Number.isFinite(parsed) || parsed < 256 || parsed > 1_048_576) {
              return errorResult(new Error("MAX_TOKENS must be a number between 256 and 1048576"));
            }
          }
          if (value !== "" && normalized.endsWith("_JSON_MODE")) {
            if (!["true", "false"].includes(value.toLowerCase())) {
              return errorResult(new Error('JSON_MODE must be "true" or "false"'));
            }
          }
          if (normalized === "MAGI_PROFILE" && value !== "") {
            const next = validateProfileName(value);
            if (!availableProfiles(options).includes(next)) {
              return errorResult(new Error(`unknown profile "${next}". Register it in MAGI_PROFILES before use.`));
            }
            // Validate against a fresh read before persisting the new default.
            runtime.reload();
            await loadConfigsForProfile(options, next);
          }
          if (normalized === "MAGI_PROFILES") {
            const next = parseProfileList(value);
            const defaults: string[] = [];
            for (const raw of allDefaultProfileNames(options)) {
              try {
                defaults.push(validateProfileName(raw));
              } catch {
                return errorResult(
                  new Error(
                    `MAGI_PROFILE has an invalid name "${raw}". Repair it with ` +
                      'set MAGI_PROFILE to a valid name, or clear it with value:"" before editing MAGI_PROFILES.',
                  ),
                );
              }
            }
            if (value === "" && defaults.length > 0) {
              return errorResult(
                new Error(
                  `clear MAGI_PROFILE before removing the profile registry (current: ${defaults.join(", ")})`,
                ),
              );
            }
            const missing = defaults.filter((name) => !next.includes(name));
            if (next.length > 0 && missing.length > 0) {
              return errorResult(
                new Error(
                  `MAGI_PROFILES must retain every configured default profile: ${missing.join(", ")}`,
                ),
              );
            }
          }

          const storageKey =
            writeProfile && unitKey
              ? profileConfigKey(writeProfile, unitKey[1] as UnitId, unitKey[2]!)
              : normalized;
          const processEnv = runtime.env?.() ?? process.env;
          if (processEnv[storageKey] !== undefined) {
            return errorResult(
              new Error(
                `${storageKey} is set in the process environment and shadows .env.local; ` +
                  "change or unset the environment variable instead",
              ),
            );
          }

          const removed = value === "";
          const unit = unitKey?.[1] as UnitId | undefined;
          const field = unitKey?.[2];
          const removedKeys = new Set([storageKey]);
          if (removed && writeProfile && unit && (field === "API_KEY" || field === "BASE_URL")) {
            // A profile credential is an explicit pair. Removing one side
            // resets the whole pair so the configuration cannot become invalid.
            removedKeys.add(profileConfigKey(writeProfile, unit, "API_KEY"));
            removedKeys.add(profileConfigKey(writeProfile, unit, "BASE_URL"));
          }
          const writeResult = removed
            ? { removed: removeEnvFileKeys(runtime.envFilePath, [...removedKeys]).removed }
            : { changed: updateEnvFileKeys(runtime.envFilePath, { [storageKey]: value }).changed };
          runtime.reload();
          const effectiveProfile =
            normalized === "MAGI_PROFILE" && removed ? undefined : selectedProfile(options, profile);
          const displayBase = Boolean(unitKey && !writeProfile);
          let configs: Record<UnitId, UnitConfig> | undefined;
          let configError: string | undefined;
          try {
            configs =
              displayBase && runtime.loadBaseConfigs
                ? await runtime.loadBaseConfigs()
                : await loadConfigsForProfile(options, effectiveProfile);
          } catch (error) {
            // Deleting the last base API key is valid, but the resulting
            // config cannot be loaded. Report the applied deletion instead.
            if (!(removed && normalized.endsWith("_API_KEY"))) {
              throw error;
            }
            configError = profileError(error);
          }
          const originInfo = configOrigins(options, effectiveProfile, displayBase);
          const nothingChanged =
            (removed && writeResult.removed?.length === 0) ||
            (!removed && writeResult.changed?.length === 0);
          return textResult({
            ...writeResult,
            target: {
              kind: writeProfile ? "profile" : "base",
              profile: writeProfile ?? "legacy",
              storageKey,
            },
            note: nothingChanged
              ? "設定値は既に同じか、削除対象のキーが存在しませんでした。"
              : removed
                ? "設定キーを削除し、サーバーのキャッシュを再読み込みしました。APIキーを削除した場合は次回審議前に再設定が必要です。"
                : "設定ファイルを更新し、サーバーのキャッシュを再読み込みしました。",
            ...profileMetadata(options, effectiveProfile),
            ...(configs ? describeConfig(configs, originInfo.origins) : {}),
            ...(originInfo.error ? { sourcesError: originInfo.error } : {}),
            ...(configError ? { configError } : {}),
          });
        }

        if (action === "snippet") {
          // The server knows its own real path, so stdio snippets are
          // copy-pasteable without the user filling anything in.
          const serverPath = nodePath.join(
            nodePath.dirname(fileURLToPath(import.meta.url)),
            "server.js",
          );
          const target = (key ?? "").toLowerCase() as SnippetTarget;
          const transport = (value ?? "").toLowerCase() === "http" ? "http" : "stdio";
          if (!SNIPPET_TARGETS.some((t) => t.id === target)) {
            return errorResult(
              new Error(
                `unknown target "${key ?? ""}". Allowed: ${SNIPPET_TARGETS.map((t) => t.id).join(", ")}.`,
              ),
            );
          }
          const snippetText = mcpSnippet(target, { transport, serverPath, host: "127.0.0.1", port: 8765 });
          return textResult({
            target,
            transport,
            snippet: snippetText,
            hint:
              transport === "http"
                ? "常駐サーバーを先に起動してください: node <repo>/dist/mcp/server.js --transport http --port 8765"
                : "クライアントが起動時にstdioサーバーを立ち上げます。常駐は不要です。",
          });
        }

        if (action === "reload") {
          if (!runtime) {
            return errorResult(new Error("config runtime is not available in this invocation"));
          }
          const effectiveProfile = selectedProfile(options, profile);
          runtime.reload();
          const configs = await loadConfigsForProfile(options, effectiveProfile);
          const originInfo = configOrigins(options, effectiveProfile);
          return textResult({
            reloaded: true,
            note: "新しい呼び出しに適用されます。実行中の審議は開始時の設定で継続します。",
            ...profileMetadata(options, effectiveProfile),
            ...describeConfig(configs, originInfo.origins),
            ...(originInfo.error ? { sourcesError: originInfo.error } : {}),
          });
        }

        // show — works even without the runtime (tests, bare invocations).
        if (profile === undefined) {
          try {
            selectedProfile(options);
          } catch (error) {
            return textResult({
              ...profileMetadata(options, undefined, true),
              envFilePath: runtime?.envFilePath ?? defaultEnvFile(),
              configError: profileError(error),
              note: "設定を解決できません。defaultProfileError/registryError を確認し、magi_config の set で修復してください。",
            });
          }
        }
        const effectiveProfile = selectedProfile(options, profile);
        const configs = await loadConfigsForProfile(options, effectiveProfile);
        const originInfo = configOrigins(options, effectiveProfile);
        return textResult({
          envFilePath: runtime?.envFilePath ?? defaultEnvFile(),
          note: "APIキーの値は表示しない。非機密設定は set（HTTPは一時サーバー方式 config-write）で変更し、.env.local を直接編集しない。APIキー値は VS Code の SecretStorage 取り込みを使う。",
          ...profileMetadata(options, effectiveProfile),
          ...describeConfig(configs, originInfo.origins),
          ...(originInfo.error ? { sourcesError: originInfo.error } : {}),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
