/**
 * Restart the MAGI MCP HTTP server.
 *
 * Safety: only a listener whose command line contains this checkout's exact
 * dist/mcp/server.js path is stopped. An unrelated process on the port is
 * refused. The replacement server is started detached and verified through
 * GET /healthz.
 *
 * Usage:
 *   node scripts/restart-http.mjs [--dry-run] [--port 8765]
 *        [--host 127.0.0.1] [--server <path>] [--timeout 300000]
 *        [--allow-config-write]
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { isIP } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

process.on("uncaughtException", (error) => {
  console.error(`[magi-restart] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
process.on("unhandledRejection", (error) => {
  console.error(`[magi-restart] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const dryRun = process.argv.includes("--dry-run");
const allowConfigWrite = process.argv.includes("--allow-config-write");
const host = argValue("host", "127.0.0.1");
const port = Number(argValue("port", "8765"));
const timeoutMs = Number(argValue("timeout", "300000"));
const serverPath = path.resolve(argValue("server", path.join(repo, "dist", "mcp", "server.js")));
function isLoopbackHost(value) {
  const normalized = value.toLowerCase().replace(/^\[|\]$/g, "");
  const family = isIP(normalized);
  if (family === 4) return normalized.split(".")[0] === "127";
  if (family === 6) return normalized === "::1" || normalized === "0:0:0:0:0:0:0:1";
  return false;
}
function healthUrl() {
  const urlHost = host.includes(":") ? `[${host.replace(/^\[|\]$/g, "")}]` : host;
  return `http://${urlHost}:${port}`;
}
if (allowConfigWrite && !isLoopbackHost(host)) {
  throw new Error(
    `--allow-config-write is only allowed on a loopback host (got: ${host})`,
  );
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`invalid port: ${port}`);
}
if (!Number.isFinite(timeoutMs) || timeoutMs < 10_000) {
  throw new Error(`invalid timeout: ${timeoutMs} (minimum 10000 ms)`);
}
if (!fs.existsSync(serverPath)) {
  throw new Error(`server.js not found: ${serverPath}. Run npm run build first.`);
}

function runPowerShell(command) {
  for (const exe of ["powershell", "pwsh"]) {
    try {
      return execFileSync(exe, ["-NoProfile", "-Command", command], {
        encoding: "utf-8",
        windowsHide: true,
      });
    } catch (error) {
      if (exe === "pwsh") throw error;
    }
  }
  throw new Error("PowerShell is not available");
}

function listenersOnPort() {
  if (process.platform === "win32") {
    const command =
      "$ids = (Get-NetTCPConnection -LocalPort " +
      port +
      " -State Listen -ErrorAction SilentlyContinue).OwningProcess | Sort-Object -Unique;" +
      'foreach ($id in $ids) { $cl = (Get-CimInstance Win32_Process -Filter ("ProcessId = " + $id)).CommandLine;' +
      ' Write-Output ("$id|$cl") }';
    const output = runPowerShell(command);
    return output
      .split(/\r?\n/)
      .filter((line) => line.includes("|"))
      .map((line) => {
        const split = line.indexOf("|");
        return { pid: Number(line.slice(0, split)), commandLine: line.slice(split + 1) };
      })
      .filter((item) => Number.isInteger(item.pid) && item.pid > 0);
  }

  const listed = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
    encoding: "utf-8",
  });
  if (listed.error) {
    throw new Error(
      `cannot inspect listeners on port ${port} (lsof unavailable): ${listed.error.message}`,
    );
  }
  // lsof exits 1 with no output when the port has no listener: that is an
  // empty result, not an inspection failure.
  if (listed.status === 1 && !listed.stdout.trim()) {
    return [];
  }
  if (listed.status !== 0) {
    throw new Error(
      `cannot inspect listeners on port ${port} (lsof exit ${listed.status}): ` +
        (listed.stderr || "").trim(),
    );
  }
  return [...new Set(listed.stdout.split(/\s+/).filter(Boolean).map(Number))]
    .filter((pid) => Number.isInteger(pid) && pid > 0)
    .map((pid) => {
      let commandLine = "";
      try {
        commandLine = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
          encoding: "utf-8",
        }).trim();
      } catch {
        // Keep an empty command line: it will be refused as unverified.
      }
      return { pid, commandLine };
    });
}

async function isUp() {
  try {
    const response = await fetch(`${healthUrl()}/healthz`, {
      signal: AbortSignal.timeout(1000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function comparisonPath(value) {
  const normalized = value.replace(/\\/g, "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function commandLineTokens(commandLine) {
  const tokens = [];
  let token = "";
  let quote = undefined;
  for (const char of commandLine) {
    if (quote) {
      if (char === quote) quote = undefined;
      else token += char;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (token) {
        tokens.push(token);
        token = "";
      }
    } else {
      token += char;
    }
  }
  if (token) tokens.push(token);
  return tokens;
}

function commandUsesServer(commandLine) {
  const wanted = comparisonPath(serverPath);
  return commandLineTokens(commandLine).some((token) => comparisonPath(token) === wanted);
}

const listeners = listenersOnPort();
const targets = listeners.filter((item) => commandUsesServer(item.commandLine));
const uniqueTargetPids = [...new Set(targets.map((item) => item.pid))];

if (listeners.length > 0 && targets.length === 0) {
  throw new Error(
    `refusing to stop an unverified process on port ${port}: ` +
      listeners.map((item) => `${item.pid} (${item.commandLine})`).join(", ") +
      ". If MAGI was launched with a relative server.js path, restart it manually once with an absolute path.",
  );
}

if (dryRun) {
  console.log(
    JSON.stringify(
      {
        dryRun: true,
        url: `${healthUrl()}/mcp`,
        serverPath,
        listening: listeners.length > 0,
        targetPids: uniqueTargetPids,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const oldPids = uniqueTargetPids;
for (const pid of oldPids) {
  try {
    if (process.platform === "win32") {
      runPowerShell(`Stop-Process -Id ${pid} -Force`);
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code !== "ESRCH") throw error;
  }
}

for (let i = 0; i < 40 && (await isUp()); i++) {
  await sleep(250);
}
if (await isUp()) {
  throw new Error(`port ${port} is still responding after stopping: ${oldPids.join(", ")}`);
}

const logDir = path.join(os.homedir(), ".magi", "logs");
fs.mkdirSync(logDir, { recursive: true });
const outLog = path.join(logDir, "magi-http.out.log");
const errLog = path.join(logDir, "magi-http.err.log");
for (const logFile of [outLog, errLog]) {
  try {
    if (fs.statSync(logFile).size > 5 * 1024 * 1024) {
      const rotated = `${logFile}.1`;
      if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
      fs.renameSync(logFile, rotated);
    }
  } catch {
    // Missing logs are expected on the first run.
  }
}
const outFd = fs.openSync(outLog, "a");
const errFd = fs.openSync(errLog, "a");
const args = [
  serverPath,
  "--transport",
  "http",
  "--host",
  host,
  "--port",
  String(port),
  "--timeout",
  String(timeoutMs),
];
if (allowConfigWrite) {
  args.push("--allow-config-write");
}
const child = spawn(process.execPath, args, {
  cwd: repo,
  detached: true,
  stdio: ["ignore", outFd, errFd],
  windowsHide: true,
});
child.unref();
fs.closeSync(outFd);
fs.closeSync(errFd);

const healthWaitMs = Math.max(15_000, Math.min(timeoutMs, 60_000));
let healthy = false;
for (let waited = 0; waited < healthWaitMs && !healthy; waited += 250) {
  await sleep(250);
  healthy = await isUp();
}
if (!healthy) {
  try {
    if (process.platform === "win32") {
      runPowerShell(`Stop-Process -Id ${child.pid} -Force`);
    } else {
      process.kill(child.pid, "SIGTERM");
    }
  } catch {
    // Best-effort cleanup; the startup error remains the useful one.
  }
  let tail = "";
  try {
    tail = fs.readFileSync(errLog, "utf-8").trim().split(/\r?\n/).slice(-30).join("\n");
  } catch {
    // The log may not exist if the process failed before writing.
  }
  throw new Error(
    `new MAGI server did not become healthy within ${healthWaitMs} ms ` +
      `(pid ${child.pid} cleanup attempted). stderr: ${errLog}` +
      (tail ? `\n${tail}` : ""),
  );
}
const url = `${healthUrl()}/mcp`;
console.log(
  JSON.stringify(
    {
      restarted: true,
      oldPids,
      newPid: child.pid,
      url,
      health: "ok",
      timeoutMs,
      allowConfigWrite,
      logs: { stdout: outLog, stderr: errLog },
    },
    null,
    2,
  ),
);
