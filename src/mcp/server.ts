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
import type { IncomingMessage, Server } from "node:http";
import { createMagiServer } from "./tools.js";
import { live } from "../core/live.js";
import { defaultEnvFile, loadUnitConfigs } from "../core/config.js";
import type { UnitId, UnitConfig } from "../core/types.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const LOOPBACK_PREFIXES = ["127.", "::ffff:127."];

/** Largest HTTP request body accepted, in bytes (finding: unbounded body). */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Maximum concurrently processed tool requests. */
const MAX_IN_FLIGHT = 4;

function log(message: string): void {
  // stdout belongs to the MCP wire protocol in stdio mode.
  process.stderr.write(`[magi] ${message}\n`);
}

function isLoopbackAddress(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(h) || LOOPBACK_PREFIXES.some((p) => h.startsWith(p));
}

/**
 * DNS-rebinding defence (finding #1): a browser on the same machine can POST
 * to 127.0.0.1 via a rebound hostname. Reject any request whose Host header
 * is not a loopback name, and reject browser-originated requests outright
 * (MCP clients do not send Origin).
 */
function isSameOriginRequest(req: IncomingMessage): boolean {
  const hostHeader = req.headers.host;
  if (!hostHeader) {
    return false;
  }
  // Host may carry a port: "127.0.0.1:8765", "[::1]:8765"
  const hostname = hostHeader.replace(/:\d+$/, "");
  if (!isLoopbackAddress(hostname)) {
    return false;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== "null") {
    return false;
  }
  return true;
}

/** Reads the body with a hard byte cap, aborting the stream when exceeded. */
async function readBodyCapped(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    return undefined;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > limit) {
      return undefined;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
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
function makeLoader(): { load: () => Promise<Record<UnitId, UnitConfig>>; reload: () => void; envFilePath: string } {
  let cached: Record<UnitId, UnitConfig> | undefined;
  const envFilePath = defaultEnvFile();
  return {
    load: async () => {
      cached ??= loadUnitConfigs();
      return cached;
    },
    // `magi_config set/reload` calls this so .env.local edits take effect
    // without restarting the MCP client.
    reload: () => {
      cached = undefined;
    },
    envFilePath,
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
  const loader = makeLoader();
  const server = createMagiServer({
    loadConfigs: loader.load,
    timeoutMs,
    configRuntime: loader,
  });
  await server.connect(new StdioServerTransport());
  log("stdio transport ready");
}

async function runHttp(host: string, port: number, timeoutMs: number): Promise<void> {
  const { createServer } = await import("node:http");
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );

  const token = process.env.MAGI_MCP_TOKEN ?? "";
  const isLoopback = isLoopbackAddress(host);
  if (!isLoopback && !token) {
    throw new Error(
      `refusing to bind ${host} without MAGI_MCP_TOKEN. ` +
        "Set a bearer token or use a loopback host.",
    );
  }

  // A single loader for the process lifetime (finding: cache churn per request).
  const loader = makeLoader();
  const loadConfigs = loader.load;
  let inFlight = 0;
  let shuttingDown = false;

  const http: Server = createServer(async (req, res) => {
    if (shuttingDown) {
      res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "5" });
      res.end(JSON.stringify({ error: "shutting_down" }));
      return;
    }
    try {
      if (req.url === "/healthz" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok", server: "magi", transport: "http" }));
        return;
      }
      // Finding #1: refuse rebound hosts and browser-originated requests.
      if (!isSameOriginRequest(req)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "forbidden" }));
        return;
      }
      if (token && !checkBearer(req.headers.authorization, token)) {
        res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      // Live deliberation status for status UIs (extension sidebar, scripts).
      if (req.url === "/live" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sessions: live.snapshots() }));
        return;
      }
      if (req.url?.startsWith("/live/") && req.method === "GET") {
        const sessionId = decodeURIComponent(req.url.slice("/live/".length));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(live.get(sessionId) ?? { idle: true, sessionId }));
        return;
      }
      const body = await readBodyCapped(req, MAX_BODY_BYTES);
      if (body === undefined) {
        res.writeHead(413, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "payload_too_large" }));
        return;
      }
      // Claim a slot synchronously after the last await, so concurrent
      // requests cannot both pass the check (TOCTOU, review #3).
      if (inFlight >= MAX_IN_FLIGHT) {
        res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "5" });
        res.end(JSON.stringify({ error: "busy" }));
        return;
      }
      inFlight++;

      try {
        // Stateless mode: an McpServer can hold only one transport, so each
        // request gets its own pair and no session state can leak.
        const server = createMagiServer({ loadConfigs: loadConfigs, timeoutMs });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await server.connect(transport);
        const cleanup = () => {
          void transport.close().catch(() => undefined);
          void server.close().catch(() => undefined);
        };
        res.once("close", cleanup);
        await transport.handleRequest(req, res, body.length > 0 ? JSON.parse(body.toString("utf-8")) : undefined);
      } finally {
        inFlight--;
      }
    } catch (error) {
      // Finding #5: never echo internals (provider messages may contain keys
      // or prompt text). Log a redacted form, answer with a generic body.
      const detail = error instanceof Error ? error.message : String(error);
      log(`request failed: ${detail.replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 200)}`);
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
    shuttingDown = true;
    log(`shutting down (in-flight: ${inFlight})`);
    http.close(() => process.exit(0));
    const drain = setInterval(() => {
      if (inFlight === 0) {
        clearInterval(drain);
        process.exit(0);
      }
    }, 100);
    setTimeout(() => process.exit(0), 5000).unref();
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
