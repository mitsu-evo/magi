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

export const SERVER_NAME = "magi";
export const SERVER_VERSION = "1.0.0";

export interface ToolServerOptions {
  /** Resolves unit configs lazily so a config error is reported per call. */
  loadConfigs: () => Promise<Record<UnitId, UnitConfig>>;
  /** Per-call timeout applied to every unit. */
  timeoutMs?: number;
}

function textResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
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
        topic: z.string().describe("相談したい内容。判定できる具体性で書く。"),
        context: z.string().optional().describe("前提・制約・関係するコードの要約。"),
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
        topic: z.string().describe("達成したい目標・解きたい課題。"),
        context: z.string().optional().describe("既存コードや制約の要約。"),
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
        subject: z.string().describe("査定対象。コード本体・diff・設計の要約。"),
        focus: z.string().optional().describe("特に見てほしい観点。"),
      },
    },
    async ({ subject, focus }) => {
      try {
        const configs = await options.loadConfigs();
        return textResult(await magiReview(configs, subject, focus ?? "", callOptions));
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
        action: z.string().describe("実行しようとしている操作。"),
        context: z.string().optional().describe("対象範囲・影響・取り消し可否。"),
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
