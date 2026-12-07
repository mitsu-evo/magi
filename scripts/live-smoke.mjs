/**
 * Live smoke test: runs magiPlan + magiConsult through the real 3 units
 * with the real API configuration (same .env.local as the Python server).
 *
 * BALTHASAR (hy4-flash) is a reasoning model: it spends tokens on
 * reasoning_content first, so we override its maxTokens to 12000 — the
 * Python server's 1600 leaves its content empty.
 *
 * Prerequisite: npm run build
 */
import { loadUnitConfigs, magiConsult, magiPlan } from "../dist/index.js";

const topic =
  "検証用トピック: VSCode拡張機能としてMAGIのconsult/planだけを先に提供する場合、最初に実装すべきUIはコマンドパレットとサイドパネルのどちらか。";
const context = "既存のOpenCode MCP版ではWebviewではなくMarkdown出力。利用者は個人開発者1名。";

const configs = loadUnitConfigs();
const balthasarMaxTokens = Number(process.env.BALTHASAR_MAX_TOKENS ?? 12000);
configs.BALTHASAR.maxTokens = balthasarMaxTokens;

console.log("unit configs:");
for (const [unit, config] of Object.entries(configs)) {
  console.log(`  ${unit}: model=${config.model} baseUrl=${config.baseUrl} maxTokens=${config.maxTokens}`);
}

console.log("\n=== magiPlan ===");
const plan = await magiPlan(configs, topic, context);
console.log(JSON.stringify(plan, null, 2));

console.log("\n=== magiConsult ===");
const consult = await magiConsult(configs, topic, context);
console.log(JSON.stringify(consult, null, 2));

// quick structural assertions
let failures = 0;
for (const entry of plan.plans) {
  if (!entry.plan || !entry.unit) {
    failures++;
    console.error(`plan entry missing plan/unit: ${JSON.stringify(entry)}`);
  }
  if (entry.error) {
    console.error(`plan ${entry.plan} (${entry.unit}) error: ${entry.error}`);
    failures++;
  }
}
if (!consult.synthesis.summary || String(consult.synthesis.summary).includes("統合に失敗")) {
  console.error(`consult synthesis problem: ${JSON.stringify(consult.synthesis)}`);
  failures++;
}

if (failures > 0) {
  process.exit(1);
}
console.log("\nLive smoke test passed.");
