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
import { loadUnitConfigs, magiConsult, magiPlan, magiReview, magiVeto } from "../dist/index.js";

const topic =
  "検証用トピック: VSCode拡張機能としてMAGIのconsult/planだけを先に提供する場合、最初に実装すべきUIはコマンドパレットとサイドパネルのどちらか。";
const context = "既存のOpenCode MCP版ではWebviewではなくMarkdown出力。利用者は個人開発者1名。";

const configs = loadUnitConfigs();
// deepseek-v4.1-flash (MELCHIOR) and hy4-flash (BALTHASAR) are reasoning
// models: their visible content comes only after the reasoning tokens, so
// 1600 leaves content empty. Give both a large budget unless configured.
for (const unit of ["MELCHIOR", "BALTHASAR"]) {
  configs[unit].maxTokens = Number(process.env[`${unit}_MAX_TOKENS`] ?? 12000);
}

console.log("unit configs:");
for (const [unit, config] of Object.entries(configs)) {
  console.log(`  ${unit}: model=${config.model} baseUrl=${config.baseUrl} maxTokens=${config.maxTokens}`);
}

console.log("\n=== magiPlan ===");
let plan = null;
let consult = null;
if (process.env.SMOKE_REVIEW_ONLY === "1") {
  console.log("(SMOKE_REVIEW_ONLY=1: skipping plan/consult)");
} else {
  plan = await magiPlan(configs, topic, context);
  console.log(JSON.stringify(plan, null, 2));

  console.log("\n=== magiConsult ===");
  consult = await magiConsult(configs, topic, context);
  console.log(JSON.stringify(consult, null, 2));
}

console.log("\n=== magiReview ===");
const reviewSubject = `function deleteAll(files) { for (const f of files) { fs.rmSync(f, { recursive: true, force: true }); } }`;
const review = await magiReview(configs, reviewSubject, "安全性とエッジケース");
console.log(JSON.stringify(review, null, 2));

console.log("\n=== magiVeto ===");
const veto = await magiVeto(
  configs,
  "一時生成物フォルダ C:\\AI\\magi-vscode\\dist を削除する（npm run build で再生成可能）",
  "git管理外のビルド成果物。再生成コマンド: npm run build",
);
console.log(JSON.stringify(veto, null, 2));

// quick structural assertions
let failures = 0;
if (plan) {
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
}
if (consult) {
  if (!consult.synthesis.summary || String(consult.synthesis.summary).includes("統合に失敗")) {
    console.error(`consult synthesis problem: ${JSON.stringify(consult.synthesis)}`);
    failures++;
  }
}
if (!["ok", "issues", "critical"].includes(review.overall) || typeof review.totalFindings !== "number") {
  console.error(`review aggregation problem: overall=${review.overall} totalFindings=${review.totalFindings}`);
  failures++;
}
for (const unit of review.units) {
  if (unit.result.error) {
    console.error(`review ${unit.unit} error: ${unit.result.error}`);
    failures++;
  }
}
if (!["APPROVE", "REJECT", "DEADLOCK"].some((v) => veto.verdict.startsWith(v))) {
  console.error(`veto verdict problem: ${veto.verdict}`);
  failures++;
}
for (const [unit, vote] of Object.entries(veto.votes)) {
  if (!["APPROVE", "REJECT", "ABSTAIN"].includes(vote.vote)) {
    console.error(`veto ${unit} invalid vote: ${JSON.stringify(vote)}`);
    failures++;
  }
}

if (failures > 0) {
  process.exit(1);
}
console.log("\nLive smoke test passed.");
