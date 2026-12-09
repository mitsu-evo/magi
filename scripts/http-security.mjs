/**
 * Security regression checks for the HTTP transport.
 * Verifies the defences added for the MAGI review findings:
 *   - DNS-rebinding / browser origin rejection (Host + Origin)
 *   - oversized body rejection (413)
 *   - bearer token enforcement when a token is configured
 *   - generic error bodies
 *
 *   node scripts/http-security.mjs
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, "..", "dist", "mcp", "server.js");
const port = 8807;
const token = "test-token-value";

let failures = 0;
function check(label, ok, detail = "") {
  if (ok) console.log(`  ok  ${label}`);
  else {
    failures++;
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function startServer(env, extraArgs = []) {
  const child = spawn(process.execPath, [entry, "--transport", "http", "--port", String(port), ...extraArgs], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server start timeout")), 10_000);
    child.stderr.on("data", (chunk) => {
      if (String(chunk).includes("listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited (${code})`));
    });
  });
  return child;
}

const toolsList = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/list",
  params: {},
});

// --- server without token -------------------------------------------------
{
  const child = await startServer({ MAGI_MCP_TOKEN: "" });
  const base = `http://127.0.0.1:${port}`;
  try {
    const ok = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: toolsList,
    });
    check("accepts a normal MCP client request", ok.status === 200, `status=${ok.status}`);

    const configSet = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "magi_config",
          arguments: { action: "set", key: "MELCHIOR_MODEL", value: "must-not-write" },
        },
      }),
    });
    const configBody = await configSet.text();
    check(
      "HTTP config writes are disabled by default",
      configSet.status === 200 && configBody.includes("config writes are disabled"),
      `status=${configSet.status}`,
    );

    // Node's fetch refuses to override Host, so test with a raw http request.
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { "Content-Type": "application/json" } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.setHeader("Host", "evil.example.com");
      req.on("error", reject);
      req.end(toolsList);
    });
    check(
      "rejects a non-loopback Host header (DNS rebinding)",
      badHostStatus === 403,
      `status=${badHostStatus}`,
    );

    const badOrigin = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: toolsList,
    });
    check("rejects a browser Origin header", badOrigin.status === 403, `status=${badOrigin.status}`);

    const big = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...JSON.parse(toolsList), pad: "x".repeat(3 * 1024 * 1024) }),
    });
    check("rejects an oversized body with 413", big.status === 413, `status=${big.status}`);

    const health = await fetch(`${base}/healthz`);
    check("healthz responds", health.status === 200);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
  }
}

// --- server with token ----------------------------------------------------
{
  const child = await startServer({ MAGI_MCP_TOKEN: token });
  const base = `http://127.0.0.1:${port}`;
  try {
    const noAuth = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: toolsList,
    });
    check("rejects a request without a bearer token", noAuth.status === 401, `status=${noAuth.status}`);

    const badAuth = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong" },
      body: toolsList,
    });
    check("rejects a wrong bearer token", badAuth.status === 401, `status=${badAuth.status}`);

    const good = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: toolsList,
    });
    check("accepts the correct bearer token", good.status === 200, `status=${good.status}`);
  } finally {
    child.kill();
  }
}

// --- explicit config-write opt-in -----------------------------------------
{
  await new Promise((r) => setTimeout(r, 300));
  const envFile = path.join(os.tmpdir(), `magi-http-config-${Date.now()}.env`);
  fs.writeFileSync(
    envFile,
    [
      "MELCHIOR_API_KEY=test-m",
      "BALTHASAR_API_KEY=test-b",
      "CASPER_API_KEY=test-c",
      "MELCHIOR_MODEL=before",
      "",
    ].join("\n"),
    "utf-8",
  );
  const child = await startServer(
    { MAGI_MCP_TOKEN: "", MAGI_ENV_FILE: envFile },
    ["--allow-config-write"],
  );
  try {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "magi_config",
          arguments: { action: "set", key: "MELCHIOR_MODEL", value: "after" },
        },
      }),
    });
    await response.text();
    check(
      "HTTP config writes work with explicit --allow-config-write",
      response.status === 200 && fs.readFileSync(envFile, "utf-8").includes("MELCHIOR_MODEL=after"),
      `status=${response.status}`,
    );
  } finally {
    child.kill();
    fs.unlinkSync(envFile);
    await new Promise((r) => setTimeout(r, 300));
  }
}

// --- refuses to bind a public host without a token ------------------------
{
  const child = spawn(process.execPath, [entry, "--transport", "http", "--host", "0.0.0.0", "--port", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, MAGI_MCP_TOKEN: "" },
  });
  const code = await new Promise((resolve) => child.once("exit", resolve));
  check("refuses a non-loopback bind without MAGI_MCP_TOKEN", code !== 0, `exit=${code}`);
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nHTTP security checks passed.");
