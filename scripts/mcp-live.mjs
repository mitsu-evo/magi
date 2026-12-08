/**
 * Live MCP tool call test (stdio): actually runs magi_plan through the
 * protocol so that schema + core wiring are verified end to end.
 * Costs real API calls; run manually.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverEntry = path.join(here, "..", "dist", "mcp", "server.js");

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverEntry, "--transport", "stdio"],
  stderr: "pipe",
});
const client = new Client({ name: "magi-live", version: "1.0.0" });
await client.connect(transport);

console.log("calling magi_plan over MCP stdio ...");
const result = await client.callTool({
  name: "magi_plan",
  arguments: {
    topic: "MCPサーバーをstdio/http両対応にした後、クライアント設定を最小限にするには何を用意すべきか。",
    context: "既存: node dist/mcp/server.js --transport stdio|http。OpenCodeとVSCodeから利用。",
  },
});

const text = result.content?.[0]?.type === "text" ? result.content[0].text : "{}";
const parsed = JSON.parse(text);
console.log("mode:", parsed.mode);
console.log("plans:", parsed.plans?.length);
for (const plan of parsed.plans ?? []) {
  console.log(`  ${plan.plan}: ${plan.plan_name ?? "(no name)"} effort=${plan.effort} error=${plan.error ?? "-"}`);
}

const ok = parsed.mode === "plan" && parsed.plans?.length === 3 && parsed.plans.every((p) => !p.error);
await client.close();
if (!ok) {
  console.error("live MCP test FAILED");
  process.exit(1);
}
console.log("live MCP test passed.");
