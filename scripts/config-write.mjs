/**
 * One-shot config writer for MAGI.
 *
 * Why: the long-running HTTP MCP server must stay read-only (no
 * --allow-config-write). When a non-secret setting really has to change, this
 * script starts a *temporary* loopback-only server with --allow-config-write,
 * calls magi_config set/reload/show, and stops it again. Nothing is edited by
 * hand and no write-enabled server is left running.
 *
 * Only non-secret, non-endpoint keys are accepted. API keys and BASE_URL
 * changes must use .env.local or the VS Code SecretStorage import.
 *
 * Usage:
 *   node scripts/config-write.mjs --key MAGI_PROFILE --value balanced
 *   node scripts/config-write.mjs --key MELCHIOR_MODEL --value deepseek-v4.1-flash --profile balanced
 *   node scripts/config-write.mjs --key CASPER_MAX_TOKENS --delete
 *   node scripts/config-write.mjs --key MAGI_PROFILE --value balanced --dry-run
 *
 * Options:
 *   --key <KEY>          required
 *   --value <VALUE>      required unless --delete
 *   --delete             remove the key (MAGI_PROFILE => legacy settings)
 *   --profile <NAME>     write inside a named profile
 *   --target base|active optional (unit settings only; not MAGI_PROFILE)
 *   --env-file <PATH>    default MAGI_ENV_FILE or <repo>/.env.local
 *   --server <PATH>      default <repo>/dist/mcp/server.js
 *   --port <PORT>        default: a free loopback port
 *   --timeout <MS>       server health timeout (default 20000)
 *   --dry-run            print the plan without starting anything
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || index + 1 >= process.argv.length) return fallback;
  return process.argv[index + 1];
}

const dryRun = process.argv.includes("--dry-run");
const del = process.argv.includes("--delete");
const key = argValue("key", "");
const value = del ? "" : argValue("value", undefined);
const profile = argValue("profile", undefined);
const targetArg = argValue("target", undefined);
const envFile = path.resolve(argValue("env-file", process.env.MAGI_ENV_FILE || path.join(repo, ".env.local")));
const serverPath = path.resolve(argValue("server", path.join(repo, "dist", "mcp", "server.js")));
const requestedPort = Number(argValue("port", "0"));
const timeoutMs = Number(argValue("timeout", "20000"));

const ALLOWED = /^(?:MAGI_PROFILE|(?:MELCHIOR|BALTHASAR|CASPER)_(?:MODEL|MAX_TOKENS|JSON_MODE))$/;
const PROFILE_NAME = /^[a-z][a-z0-9_]{0,31}$/;

function fail(message) {
  console.error(`[magi-config-write] ${message}`);
  process.exit(1);
}

if (!key) fail("--key is required (e.g. --key MAGI_PROFILE --value balanced)");
if (!ALLOWED.test(key)) {
  fail(
    `${key} is not writable through the one-shot path. ` +
      "Allowed: MAGI_PROFILE, *_MODEL, *_MAX_TOKENS, *_JSON_MODE. " +
      "API keys and BASE_URL must use .env.local or the VS Code SecretStorage import.",
  );
}
if (!del && value === undefined) fail("--value is required unless --delete is used");
if (!del && /[\r\n]/.test(value)) fail("value must not contain CR/LF");
if (profile !== undefined && !PROFILE_NAME.test(profile)) fail(`invalid profile name: ${profile}`);
if (key === "MAGI_PROFILE" && profile !== undefined) {
  fail("MAGI_PROFILE is global; do not combine it with --profile");
}
const target = targetArg;
if (target !== undefined && target !== "base" && target !== "active") {
  fail(`invalid --target ${target} (expected base|active)`);
}
if (key === "MAGI_PROFILE" && target !== undefined) {
  fail("--target is only for <UNIT>_* settings; MAGI_PROFILE is global");
}
if (!fs.existsSync(envFile)) fail(`environment file not found: ${envFile}`);
if (!fs.existsSync(serverPath)) fail(`server.js not found: ${serverPath} (run npm run build)`);
if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
  fail(`invalid port: ${requestedPort}`);
}
if (!Number.isFinite(timeoutMs) || timeoutMs < 5000) fail(`invalid timeout: ${timeoutMs}`);

if (dryRun) {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        envFile,
        key,
        value: del ? undefined : value,
        delete: del,
        profile,
        target,
        serverPath,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort() {
  if (requestedPort > 0) return requestedPort;
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function redact(text) {
  return String(text)
    .replace(/(_API_KEY\s*=\s*)[^\s]+/gi, "$1<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1<redacted>")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-<redacted>");
}

async function waitForExit(child, ms) {
  if (child.exitCode !== null) return true;
  const exited = await Promise.race([
    once(child, "exit").then(() => true),
    sleep(ms).then(() => false),
  ]);
  return exited;
}

let child;
let client;
let output;
let tempPort;
try {
  const port = await freePort();
  tempPort = port;
  const base = `http://127.0.0.1:${port}`;
  let stderr = "";
  const childEnv = {
    ...process.env,
    MAGI_ENV_FILE: envFile,
    MAGI_MCP_TOKEN: "",
  };
  delete childEnv.MAGI_PROFILE;

  child = spawn(
    process.execPath,
    [
      serverPath,
      "--transport",
      "http",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--allow-config-write",
    ],
    {
      cwd: repo,
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv,
      windowsHide: true,
    },
  );
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
    if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
  });
  child.once("error", (error) => {
    stderr += `\nspawn error: ${error.message}`;
  });

  let healthy = false;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(500) });
      if (response.ok) {
        healthy = true;
        break;
      }
    } catch {
      // Not up yet.
    }
    await sleep(150);
  }
  if (!healthy) {
    throw new Error(
      `temporary MAGI server did not become healthy on ${base}` +
        (stderr ? `\n${redact(stderr.slice(-4000))}` : ""),
    );
  }

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`));
  client = new Client({ name: "magi-config-write", version: "1.0.0" });
  await client.connect(transport);

  const args = { action: "set", key, value };
  if (profile !== undefined) args.profile = profile;
  if (target !== undefined) args.target = target;
  if (del) args.value = "";

  const setResult = await client.callTool({ name: "magi_config", arguments: args });
  const setText = setResult.content?.find((item) => item.type === "text")?.text ?? "";
  let setPayload;
  try {
    setPayload = JSON.parse(setText);
  } catch {
    setPayload = { raw: setText };
  }
  if (setPayload.error) {
    throw new Error(`magi_config set failed: ${setPayload.message || setPayload.error}`);
  }

  await client.callTool({ name: "magi_config", arguments: { action: "reload" } });
  const showResult = await client.callTool({
    name: "magi_config",
    arguments: { action: "show", ...(profile !== undefined ? { profile } : {}) },
  });
  const showText = showResult.content?.find((item) => item.type === "text")?.text ?? "";
  let showPayload;
  try {
    showPayload = JSON.parse(showText);
  } catch {
    showPayload = {};
  }
  const units = {};
  for (const [unit, cfg] of Object.entries(showPayload.units || {})) {
    units[unit] = {
      model: cfg.model,
      baseUrl: cfg.baseUrl,
      maxTokens: cfg.maxTokens,
      jsonMode: cfg.jsonMode,
      apiKey: cfg.apiKey ? "configured" : "missing",
    };
  }

  output = {
    ok: true,
    envFile,
    key,
    delete: del || value === "",
    profile,
    target,
    changed: setPayload.changed ?? [],
    removed: setPayload.removed ?? [],
    effectiveProfile: showPayload.profile ?? null,
    units,
    temporaryServerPort: tempPort,
    temporaryServerPid: child ? child.pid : null,
  };
} catch (error) {
  console.error(`[magi-config-write] ${redact(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 1;
} finally {
  if (client) {
    await Promise.race([client.close().catch(() => undefined), sleep(3000)]);
  }
  if (child && child.exitCode === null) {
    child.kill();
    const exited = await waitForExit(child, 3000);
    if (!exited && child.exitCode === null) {
      child.kill("SIGKILL");
      await waitForExit(child, 1500);
    }
  }
}
if (output) {
  const stopped = !child || child.exitCode !== null || child.signalCode !== null;
  output.temporaryServerStopped = stopped;
  console.log(JSON.stringify(output, null, 2));
  if (!stopped) process.exitCode = 1;
}
