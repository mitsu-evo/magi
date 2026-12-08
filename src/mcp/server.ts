/**
 * MAGI MCP server entry point.
 *
 * Two transports, one code path:
 *   stdio (default) — spawn from a client config; nothing but MCP messages
 *                     may touch stdout, diagnostics go to stderr.
 *   http            — Streamable HTTP, bound to loopback by default.
 *                     Binding to a non-loopback host requires a bearer token
 *                     (MAGI_MCP_TOKEN) so an accidental public bind cannot
 *                     expose the tool to the network unauthenticated.
 *
 * Usage:
 *   node dist/mcp/server.js [--transport stdio|http] [--port 8765]
 *                           [--host 127.0.0.1] [--timeout 180000]
 */
import { parseArgs } from "node:util";
import { timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import { createMagiServer } from "./tools.js";
import { loadUnitConfigs } from "../core/config.js";
import type { UnitId, UnitConfig } from "../core/types.js";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

function log(message: string): void {
  // stdout belongs to the MCP wire protocol in stdio mode.
  process.stderr.write(`[magi-mcp] ${message}\n`);
}

function parseCli() {
  const { values } = parseArgs({
    options: {
      transport: { type: "string", default: "stdio" },
      port: { type: "string", default: "8765" },
      host: { type: "string", default: "127.0.0.1" },
      timeout: { type: "string", default: "180000" },
      help: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });

  const transport = String(values.transport);
  if (transport !== "stdio" && transport !== "http") {
    throw new Error(`--transport must be stdio or http (got: ${transport})`);
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--port must be 1-65535 (got: ${values.port})`);
  }
  const timeoutMs = Number(values.timeout);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 10_000) {
    throw new Error(`--timeout must be >= 10000 ms (got: ${values.timeout})`);
  }
  return { transport, port, host: String(values.host), timeoutMs, help: Boolean(values.help) };
}

/** Same fallback chain as the core: env vars win over the shared .env file. */
function makeLoader() {
  let cached: Record<UnitId, UnitConfig> | undefined;
  return async (): Promise<Record<UnitId, UnitConfig>> => {
    cached ??= loadUnitConfigs();
    return cached;
  };
}

function checkBearer(header: string | undefined, expected: string): boolean {
  if (!header?.toLowerCase().startsWith("bearer ")) {
    return false;
  }
  const provided = Buffer.from(header.slice(7).trim());
  const wanted = Buffer.from(expected);
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

async function runStdio(timeoutMs: number): Promise<void> {
  // Imported lazily so HTTP builds never touch stdio and vice versa.
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  const server = createMagiServer({ loadConfigs: makeLoader(), timeoutMs });
  await server.connect(new StdioServerTransport());
  log("stdio transport ready");
}

async function runHttp(host: string, port: number, timeoutMs: number): Promise<void> {
  const { createServer } = await import("node:http");
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );

  const token = process.env.MAGI_MCP_TOKEN ?? "";
  const isLoopback = LOOPBACK.has(host);
  if (!isLoopback && !token) {
    throw new Error(
      `refusing to bind ${host} without MAGI_MCP_TOKEN. ` +
        "Set a bearer token or use a loopback host.",
    );
  }

  const http: Server = createServer(async (req, res) => {
    try {
      if (req.url === "/healthz" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", server: "magi", transport: "http" }));
        return;
      }
      if (token && !checkBearer(req.headers.authorization, token)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      // Stateless mode: an McpServer instance can hold only one transport, so
      // each request gets its own pair. This also means no session state can
      // leak between callers.
      const server = createMagiServer({ loadConfigs: makeLoader(), timeoutMs });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await server.connect(transport);
      res.on("close", () => {
        void transport.close();
      });
      await transport.handleRequest(req, res);
    } catch (error) {
      log(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "internal error" }));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => resolve());
  });
  log(`http transport listening on ${host}:${port}${token ? " (bearer required)" : ""}`);

  const shutdown = () => {
    log("shutting down");
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function main(): Promise<void> {
  const cli = parseCli();
  if (cli.help) {
    log("usage: node dist/mcp/server.js [--transport stdio|http] [--port 8765] [--host 127.0.0.1]");
    return;
  }
  if (cli.transport === "stdio") {
    await runStdio(cli.timeoutMs);
  } else {
    await runHttp(cli.host, cli.port, cli.timeoutMs);
  }
}

main().catch((error) => {
  log(`fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
