/**
 * Confirms that JSON mode is on the wire and that each unit returns content
 * when asked a question with an obvious defect to find.
 */
import { loadUnitConfigs } from "../dist/index.js";
import { magiReview } from "../dist/index.js";

const configs = loadUnitConfigs();
console.log("jsonMode per unit:");
for (const [unit, cfg] of Object.entries(configs)) {
  console.log(`  ${unit}: ${cfg.jsonMode} (maxTokens=${cfg.maxTokens})`);
}

const subject = `function readConfig(path) {
  const raw = fs.readFileSync(path, "utf-8");
  return JSON.parse(raw);
}`;

const result = await magiReview(configs, subject, "エラー処理の欠如を指摘してください");
console.log(`\noverall=${result.overall} findings=${result.totalFindings}`);
for (const unit of result.units) {
  const n = Array.isArray(unit.result.findings) ? unit.result.findings.length : 0;
  console.log(`  ${unit.unit}: ${unit.result.overall} findings=${n}${unit.result.error ? " error=" + unit.result.error : ""}`);
}
