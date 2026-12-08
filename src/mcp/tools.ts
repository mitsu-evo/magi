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
import { defaultEnvFile, updateEnvFileKeys } from "../core/config.js";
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
  loadConfigs: () => Promise<Record<UnitId, UnitConfig>>;
  /** Per-call timeout applied to every unit. */
  timeoutMs?: number;
  /**
   * Config runtime for the `magi_config` tool: invalidates the server's
   * cached configs after a change. Optional; without it show still works
   * but set/reload report that they are unavailable.
   */
  configRuntime?: {
    reload: () => void;
    /** Path of the .env file the server reads; shown to the operator. */
    envFilePath: string;
  };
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
    /refusing to write|not configurable|MAX_TOKENS must|JSON_MODE must|set requires|config runtime/i.test(detail);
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
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ topic, context, sessionId, participants }) => {
      try {
        const configs = await options.loadConfigs();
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
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ topic, context, sessionId, participants }) => {
      try {
        const configs = await options.loadConfigs();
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
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ subject, focus, sessionId, participants }) => {
      try {
        const configs = await options.loadConfigs();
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
        participants: z
          .array(z.enum(["MELCHIOR", "BALTHASAR", "CASPER"]))
          .optional()
          .describe("参加させるユニット（省略時は全3席）。"),
      },
    },
    async ({ action, context, sessionId, participants }) => {
      try {
        const configs = await options.loadConfigs();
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
    /^(MELCHIOR|BALTHASAR|CASPER)_(MODEL|BASE_URL|MAX_TOKENS|JSON_MODE)$|^MAGI_ENV_FILE$/;
  function describeConfig(configs: Record<UnitId, UnitConfig>) {
    return {
      units: Object.fromEntries(
        Object.entries(configs).map(([unit, config]) => [
          unit,
          {
            model: config.model,
            baseUrl: config.baseUrl,
            maxTokens: config.maxTokens,
            jsonMode: Boolean(config.jsonMode),
            apiKey: "configured",
          },
        ]),
      ),
    };
  }

  server.registerTool(
    "magi_config",
    {
      title: "MAGI config (show / set / reload)",
      description:
        "MAGIの実効設定を表示・変更する。APIキーはここでは扱わない（.env.local を直接編集するか、" +
        "VS Code拡張のSecretStorage取り込みを使う）。set の後は自動でリロードされる。" +
        "snippet では OpenCode/Claude/Codex 等へ貼り付ける導入用設定を生成する。",
      inputSchema: {
        action: z
          .enum(["show", "set", "reload", "snippet"])
          .describe("show=表示 / set=変更 / reload=再読み込み / snippet=導入用設定の生成"),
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
          .describe("set用の新しい値。snippet用: トランスポート (stdio | http)。"),
      },
    },
    async ({ action, key, value }) => {
      try {
        const runtime = options.configRuntime;

        if (action === "set") {
          if (!runtime) {
            return errorResult(new Error("config runtime is not available in this invocation"));
          }
          if (!key || value === undefined) {
            return errorResult(new Error('set requires "key" and "value"'));
          }
          const normalized = key.toUpperCase();
          if (normalized.endsWith("_API_KEY")) {
            return errorResult(
              new Error(
                `refusing to write secret key "${normalized}" via model context. ` +
                  "Edit .env.local directly or use the VS Code extension's SecretStorage import.",
              ),
            );
          }
          if (!ALLOWED_KEY.test(normalized)) {
            return errorResult(
              new Error(
                `key "${key}" is not configurable here. Allowed: <UNIT>_MODEL, <UNIT>_BASE_URL, ` +
                  "<UNIT>_MAX_TOKENS, <UNIT>_JSON_MODE, MAGI_ENV_FILE.",
              ),
            );
          }
          if (normalized.endsWith("_MAX_TOKENS")) {
            const parsed = Number(value);
            if (!Number.isFinite(parsed) || parsed < 256 || parsed > 1_048_576) {
              return errorResult(new Error("MAX_TOKENS must be a number between 256 and 1048576"));
            }
          }
          if (normalized.endsWith("_JSON_MODE")) {
            if (!["true", "false"].includes(value.toLowerCase())) {
              return errorResult(new Error('JSON_MODE must be "true" or "false"'));
            }
          }
          const { changed } = updateEnvFileKeys(runtime.envFilePath, { [normalized]: value });
          runtime.reload();
          const configs = await options.loadConfigs();
          return textResult({
            changed,
            note: "設定ファイルを更新し、サーバーのキャッシュを再読み込みしました。",
            ...describeConfig(configs),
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
          runtime.reload();
          const configs = await options.loadConfigs();
          return textResult({
            reloaded: true,
            ...describeConfig(configs),
          });
        }

        // show — works even without the runtime (tests, bare invocations).
        const configs = await options.loadConfigs();
        return textResult({
          envFilePath: runtime?.envFilePath ?? defaultEnvFile(),
          note: "APIキーの値は表示しない。変更は set（非機密）か .env.local の直接編集で行う。",
          ...describeConfig(configs),
        });
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
