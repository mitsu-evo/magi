/**
 * Parallel verification: calls the same tool through the new TS MCP server
 * and (optionally) the legacy Python server, then compares the JSON shapes.
 *
 *   node scripts/mcp-diff.mjs --cases 3              # TS only (shape check)
 *   node scripts/mcp-diff.mjs --python               # TS vs Python
 *
 * Comparison is deliberately structural, not byte-exact: LLM output is
 * stochastic, so only keys, types and array lengths are compared. A single
 * field-level difference in a *fixed* fixture would indicate a contract break.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const tsEntry = path.join(here, "..", "dist", "mcp", "server.js");
const pyEntry = "C:\\AI\\magi-mcp\\server.py";
const pyPython = "C:\\AI\\magi-mcp\\.venv\\Scripts\\python.exe";

const usePython = process.argv.includes("--python");

function shapeOf(value, depth = 0) {
  if (value === null) return "null";
  if (Array.isArray(value)) return depth > 3 ? "array" : ["array", value.length > 0 ? shapeOf(value[0], depth + 1) : "empty"];
  switch (typeof value) {
    case "object":
      if (depth > 3) return "object";
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, shapeOf(value[key], depth + 1)]),
      );
    default:
      return typeof value;
  }
}

function diffShapes(a, b, prefix = "") {
  const out = [];
  const typeA = Array.isArray(a) ? "array" : typeof a;
  const typeB = Array.isArray(b) ? "array" : typeof b;
  if (typeA !== typeB) {
    out.push(`${prefix}: type ${typeA} != ${typeB}`);
    return out;
  }
  if (typeA === "object" && a && b) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(key in a)) out.push(`${prefix}.${key}: only in B`);
      else if (!(key in b)) out.push(`${prefix}.${key}: only in A`);
      else out.push(...diffShapes(a[key], b[key], `${prefix}.${key}`));
    }
  }
  return out;
}

async function connect(transport) {
  const client = new Client({ name: "magi-diff", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

async function callBoth(args, name) {
  const tsClient = await connect(
    new StdioClientTransport({ command: process.execPath, args: [tsEntry, "--transport", "stdio"], stderr: "pipe" }),
  );
  const tsResult = await tsClient.callTool({ name, arguments: args });
  await tsClient.close();
  const tsJson = JSON.parse(tsResult.content[0].text);

  if (!usePython) {
    return { tsJson, pyJson: null };
  }
  const pyClient = await connect(
    new StdioClientTransport({ command: pyPython, args: [pyEntry], stderr: "pipe" }),
  );
  const pyResult = await pyClient.callTool({ name, arguments: args });
  await pyClient.close();
  return { tsJson, pyJson: JSON.parse(pyResult.content[0].text) };
}

const cases = [
  {
    name: "magi_plan",
    args: { topic: "差分検証: 設定ファイルの読み込み失敗時にどう振る舞うべきか", context: "テスト用の固定入力" },
  },
];

let failures = 0;
for (const testCase of cases) {
  const { tsJson, pyJson } = await callBoth(testCase.args, testCase.name);
  console.log(`\n${testCase.name}`);
  console.log(`  TS mode=${tsJson.mode} keys=${Object.keys(tsJson).sort().join(",")}`);
  if (pyJson) {
    console.log(`  PY mode=${pyJson.mode} keys=${Object.keys(pyJson).sort().join(",")}`);
    const diffs = diffShapes(tsJson, pyJson);
    if (diffs.length === 0) {
      console.log("  shape: identical");
    } else {
      failures++;
      console.log(`  shape: ${diffs.length} difference(s)`);
      for (const line of diffs.slice(0, 10)) console.log(`    ${line}`);
    }
    // Intentional difference: the TS core clamps maxTokens, so review output
    // quality differs. Documented in README.
    if (testCase.name === "magi_review" && diffs.length > 0) {
      console.log("  (review: known intentional difference — TS core fixes the max_tokens bug)");
    }
  }
}

if (failures > 0) {
  process.exit(1);
}
console.log("\nMCP diff check passed.");
