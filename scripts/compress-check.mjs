/**
 * Verifies that an oversized review subject is compressed automatically and
 * still produces usable findings (previously the units returned nothing).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

const big = [
  "src/mcp/server.ts",
  "src/mcp/tools.ts",
  "src/providers/openaiCompatible.ts",
  "src/core/config.ts",
  "src/core/engine.ts",
  "src/core/veto.ts",
]
  .map((rel) => `## ${rel}\n\`\`\`ts\n${fs.readFileSync(path.join(root, rel), "utf-8")}\n\`\`\``)
  .join("\n\n");

console.log(`raw subject chars: ${big.length}`);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "mcp", "server.js"), "--transport", "stdio"],
  stderr: "pipe",
});
const client = new Client({ name: "magi-compress-check", version: "1.0.0" });
await client.connect(transport);

const result = await client.callTool(
  {
    name: "magi_review",
    arguments: {
      subject: big,
      focus: "セキュリティ上の重大な欠陥のみ（high優先）",
    },
  },
  undefined,
  { timeout: 900_000, maxTotalTimeout: 900_000 },
);

const parsed = JSON.parse(result.content[0].text);
console.log(`overall=${parsed.overall} findings=${parsed.totalFindings}`);
for (const unit of parsed.units ?? []) {
  const n = Array.isArray(unit.result?.findings) ? unit.result.findings.length : 0;
  console.log(`  ${unit.unit}: ${unit.result?.overall} findings=${n}${unit.result?.error ? " (failed)" : ""}`);
}

// A usable run means at least two units produced output despite the large input.
const answered = (parsed.units ?? []).filter((u) => !u.result?.error).length;
await client.close();
if (answered < 2) {
  console.error("compression check FAILED: fewer than 2 units answered");
  process.exit(1);
}
console.log("compression check passed.");
