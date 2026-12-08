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
import { magiConsult, magiPlan, magiReview, magiVeto } from "../core/engine.js";
import { compressSubject } from "../core/compress.js";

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
  const code = isConfig ? "config_error" : "upstream_error";
  const message = isConfig
    ? "APIキーが未設定です。MAGI: APIキーを設定 を実行してください。"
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
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  const callOptions = { timeoutMs: options.timeoutMs };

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
      },
    },
    async ({ topic, context }) => {
      try {
        const configs = await options.loadConfigs();
        return textResult(await magiConsult(configs, topic, context ?? "", callOptions));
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
      },
    },
    async ({ topic, context }) => {
      try {
        const configs = await options.loadConfigs();
        return textResult(await magiPlan(configs, topic, context ?? "", callOptions));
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
      },
    },
    async ({ subject, focus }) => {
      try {
        const configs = await options.loadConfigs();
        // Oversized subjects starve the reasoning budget (measured), so they
        // are compressed automatically instead of failing.
        const compressed = compressSubject(subject);
        return textResult(await magiReview(configs, compressed, focus ?? "", callOptions));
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
      },
    },
    async ({ action, context }) => {
      try {
        const configs = await options.loadConfigs();
        return textResult(await magiVeto(configs, action, context ?? "", callOptions));
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}
