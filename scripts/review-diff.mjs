/**
 * MAGI CI gate: reviews a diff with the 3 units — but first decides whether
 * MAGI is worth the cost (the same gate the AGENTS.md policy requires).
 *
 * Gates (in order):
 *   1. Secret pre-scan: if the diff contains apparent credentials, fail
 *      BEFORE any external API call (nothing is sent anywhere).
 *   2. Size gate: diffs under --min-lines changed lines are skipped.
 *   3. MAGI review: exit 1 only when overall === "critical".
 *
 * Usage:
 *   node scripts/review-diff.mjs [--staged] [--base <ref>] [--diff-file <path>]
 *        [--min-lines 40] [--context "追加の審査視点"]
 *
 * Exit codes: 0 = pass / skipped, 1 = critical findings or secrets, 2 = error
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadUnitConfigs, magiReview, REASONING_MIN_MAX_TOKENS } from "../dist/index.js";

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function gitDiffStaged() {
  return execFileSync("git", ["diff", "--cached"], { encoding: "utf-8", maxBuffer: 10 * 1024 * 1024 });
}

function gitDiffBase(base) {
  return execFileSync("git", ["diff", `${base}...HEAD`], { encoding: "utf-8", maxBuffer: 10 * 1024 * 1024 });
}

// --- gate 1: secret pre-scan (fail closed, no external call) ---------------
const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key block"],
  [/sk-[A-Za-z0-9]{8,}/, "OpenAI-style key (sk-...)"],
  [/AKIA[0-9A-Z]{16}/, "AWS access key id"],
  [/ghp_[A-Za-z0-9]{20,}/, "GitHub token (ghp_...)"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/(?:password|passwd|pwd)\s*[:=]\s*\S{8,}/i, "plaintext password assignment"],
  [/(?:api[_-]?key|token)\s*[:=]\s*["']?[A-Za-z0-9_\-]{16,}/i, "api key assignment"],
];

// --- collect diff ----------------------------------------------------------
const minLines = Number(argValue("min-lines", "40"));
const context = argValue("context", "コミット前のCIゲート審査: 意味のある重要欠陥のみ報告");
let diff;
let source;
if (argValue("diff-file", null)) {
  const buf = readFileSync(argValue("diff-file"));
  // Windows PowerShell `>` writes UTF-16LE with BOM — handle both encodings.
  diff = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString("utf16le").slice(1) : buf.toString("utf-8");
  if (diff.startsWith("\uFEFF")) {
    diff = diff.slice(1);
  }
  source = `file:${argValue("diff-file")}`;
} else if (hasFlag("base")) {
  const base = argValue("base", "main");
  diff = gitDiffBase(base);
  source = `git diff ${base}...HEAD`;
} else {
  diff = gitDiffStaged();
  source = "git diff --cached";
}

const changed = diff
  .split("\n")
  .filter((line) => (line.startsWith("+") && !line.startsWith("+++")) || (line.startsWith("-") && !line.startsWith("---")))
  .length;

console.error(`[magi-gate] diff=${source} changedLines=${changed} minLines=${minLines}`);

if (changed === 0) {
  console.error("[magi-gate] PASS (skipped): no diff");
  process.exit(0);
}

for (const [pattern, label] of SECRET_PATTERNS) {
  if (pattern.test(diff)) {
    console.error(`[magi-gate] FAIL: diff appears to contain a ${label}. Blocked before any external API call.`);
    process.exit(1);
  }
}

if (changed < minLines) {
  console.error(`[magi-gate] PASS (skipped): ${changed} < ${minLines} changed lines — MAGI not worth the cost`);
  process.exit(0);
}

// --- MAGI review -----------------------------------------------------------
const configs = loadUnitConfigs();
for (const unit of ["MELCHIOR", "BALTHASAR"]) {
  configs[unit].maxTokens = Math.max(configs[unit].maxTokens, REASONING_MIN_MAX_TOKENS);
}

const result = await magiReview(configs, diff, context, { timeoutMs: 300_000 });

const counts = { high: 0, medium: 0, low: 0 };
for (const unit of result.units) {
  for (const finding of Array.isArray(unit.result.findings) ? unit.result.findings : []) {
    const severity = String(finding.severity ?? "low");
    counts[severity] = (counts[severity] ?? 0) + 1;
  }
}
console.error(`[magi-gate] overall=${result.overall} findings: high=${counts.high} medium=${counts.medium} low=${counts.low}`);

for (const unit of result.units) {
  const findings = Array.isArray(unit.result.findings) ? unit.result.findings : [];
  for (const finding of findings) {
    if (String(finding.severity) === "high") {
      console.error(`[magi-gate] HIGH ${unit.unit}: ${finding.title} — ${finding.suggestion ?? ""}`);
    }
  }
  if (unit.result.error) {
    console.error(`[magi-gate] unit ${unit.unit} failed: ${unit.result.error}`);
  }
}

if (result.overall === "critical") {
  console.error("[magi-gate] BLOCKED: overall critical");
  process.exit(1);
}
console.error("[magi-gate] PASS");
process.exit(0);
