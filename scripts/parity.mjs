/**
 * Parity check: run the same fixtures through the TS core (dist build) and
 * through the original Python implementation (scripts/parity.py using
 * C:\AI\magi-mcp\server.py), then diff the results case by case.
 *
 * Prerequisite: npm run build
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { extractFirstJsonObject } from "../dist/core/json.js";
import { loadEnvFileInto } from "../dist/core/envfile.js";
import { normalizeVoteResult, vetoDecision } from "../dist/core/veto.js";
import { aggregateReview } from "../dist/core/review.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixturesPath = path.join(here, "parity-fixtures.json");
const python = "C:\\AI\\magi-mcp\\.venv\\Scripts\\python.exe";

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const fixtures = JSON.parse(fs.readFileSync(fixturesPath, "utf-8"));

const expected = JSON.parse(
  execFileSync(python, [path.join(here, "parity.py"), fixturesPath], { encoding: "utf-8" }),
);

let failures = 0;
function check(kind, caseName, expectedValue, actualValue) {
  if (deepEqual(expectedValue, actualValue)) {
    console.log(`  ok  ${kind} / ${caseName}`);
  } else {
    failures++;
    console.log(`FAIL  ${kind} / ${caseName}`);
    console.log(`      python: ${JSON.stringify(expectedValue)}`);
    console.log(`      ts    : ${JSON.stringify(actualValue)}`);
  }
}

console.log("extract (server.py _extract_json vs TS extractFirstJsonObject):");
fixtures.extract.forEach((fixture, index) => {
  check("extract", fixture.name, expected.extract[index], extractFirstJsonObject(fixture.text));
});

console.log("envfile (server.py _load_env_file vs TS loadEnvFileInto):");
fixtures.envfile.forEach((fixture, index) => {
  const data = Buffer.from(fixture.content, "utf-8");
  const bytes = fixture.bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), data]) : data;
  const file = path.join(os.tmpdir(), `magi-parity-${index}.env`);
  fs.writeFileSync(file, bytes);
  const env = {};
  loadEnvFileInto(env, file);
  fs.unlinkSync(file);
  check("envfile", fixture.name, expected.envfile[index], env);
});

console.log("vetoNormalize (server.py magi_veto vote parsing vs TS normalizeVoteResult):");
fixtures.vetoNormalize.forEach((fixture, index) => {
  check("vetoNormalize", fixture.name, expected.vetoNormalize[index], normalizeVoteResult(fixture.parsed));
});

console.log("veto (server.py magi_veto majority vs TS vetoDecision):");
fixtures.veto.forEach((fixture, index) => {
  check("veto", fixture.name, expected.veto[index], vetoDecision(fixture.votes));
});

console.log("review (server.py magi_review aggregation vs TS aggregateReview):");
fixtures.review.forEach((fixture, index) => {
  const actual = aggregateReview(fixture.units.map((u) => ({ result: u })));
  check("review", fixture.name, expected.review[index], {
    overall: actual.overall,
    total_findings: actual.totalFindings,
  });
});

if (failures > 0) {
  console.error(`\n${failures} case(s) FAILED`);
  process.exit(1);
}
console.log("\nAll parity cases passed.");
