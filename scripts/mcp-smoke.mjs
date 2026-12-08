/**
 * MCP protocol smoke test: starts the server over both transports and calls
 * tools/list through the official SDK client. Does not hit the LLM APIs.
 *
 *   node scripts/mcp-smoke.mjs
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, "..", "dist", "mcp", "server.js");
const expectedTools = ["magi_config", "magi_consult", "magi_live", "magi_plan", "magi_review", "magi_veto"];

let failures = 0;
function check(label, ok, detail = "") {
  if (ok) {
    console.log(`  ok  ${label}`);
  } else {
    failures++;
    console.log(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

// --- stdio -----------------------------------------------------------------
{
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, "--transport", "stdio"],
    stderr: "pipe",
  });
  const client = new Client({ name: "magi-smoke", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  check("stdio: tools/list", JSON.stringify(names) === JSON.stringify([...expectedTools].sort()), names.join(","));
  for (const tool of tools) {
    const props = Object.keys(tool.inputSchema?.properties ?? {});
    const required = tool.inputSchema?.required ?? [];
    const wanted =
      tool.name === "magi_review"
        ? "subject"
        : tool.name === "magi_veto" || tool.name === "magi_config"
          ? "action"
          : tool.name === "magi_live"
            ? null // zero-argument status tool: no required input
            : "topic";
    if (wanted === null) {
      check(`stdio: ${tool.name} schema`, true);
    } else {
      check(`stdio: ${tool.name} schema`, props.includes(wanted) && required.includes(wanted), `props=${props}`);
    }
  }
  await client.close();
}

// --- http ------------------------------------------------------------------
{
  const port = 8799;
  const child = spawn(process.execPath, [serverEntry, "--transport", "http", "--port", String(port)], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("http server did not start in 10s")), 10_000);
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      process.stderr.write(text);
      if (text.includes("listening on")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (code ${code})`));
    });
  });

  try {
    await ready;

    const unauth = await fetch(`http://127.0.0.1:${port}/healthz`);
    check("http: /healthz", unauth.status === 200);

    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    const client = new Client({ name: "magi-smoke", version: "1.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    check("http: tools/list", JSON.stringify(names) === JSON.stringify([...expectedTools].sort()), names.join(","));
    await client.close();
  } finally {
    child.kill();
  }
}

if (failures > 0) {
  console.error(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nMCP smoke passed (stdio + http).");
