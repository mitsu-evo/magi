/** Micro-benchmark: which part of scoreRange costs the most? */
import { compressSubject } from "../dist/index.js";

const RISK_WORDS = [
  "TODO", "FIXME", "HACK", "XXX", "SECURITY", "INSECURE", "DANGER", "WARNING",
  "WARN", "CAUTION", "UNSAFE", "DEPRECATED", "BYPASS", "TRUST", "SANITIZE",
  "SANITISE", "ESCAPE", "INJECTION", "RACE", "LEAK",
];
const ALWAYS_KEEP = 200;
const MAX_SCORE = 255;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|\*\/|#(?!include)|<!--|--\s)/;
const HEADING = /^\s*#{1,4}\s/;
const FILE_MARKER = /^\s*(```|\/\/ =|##\s|###\s)/;
const IMPORTANT_COMMENT = /\b(TODO|FIXME|HACK|XXX|SECURITY|INSECURE|DANGER|WARNING|WARN|CAUTION|UNSAFE|DEPRECATED|BYPASS|TRUST|SANITI[ZS]E|ESCAPE|INJECTION|RACE|LEAK)\b/i;
const CONTROL_FLOW = /\b(async|await|throw|catch|finally|import|export|return)\b/;
const SECURITY_WORDS = /\b(password|secret|token|key|auth|https?|redirect|limit|timeout|max|min)\b/i;
const STRUCTURE = /(<\/?|\{\s*$|\}\s*$)/;
const CODE_LIKE = /[;{}=()[\]]|=>|\b(const|let|var|function|class|import|export|return|throw|await|async)\b/;

function hasRiskWordViaUpper(line) {
  const upper = line.toUpperCase();
  for (const w of RISK_WORDS) if (upper.includes(w)) return true;
  return false;
}

function hasRiskWordViaSingleRegex(line) {
  return IMPORTANT_COMMENT.test(line);
}

function makeLines(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    if (i % 17 === 0) out.push("# File section " + i);
    else if (i % 11 === 0) out.push("// SECURITY: never trust input " + i);
    else if (i % 3 === 0) out.push(`const value${i} = await compute(input, token);`);
    else out.push(`// filler comment ${i}`);
  }
  return out;
}

const lines = makeLines(5627);
const N = 40;

function time(label, fn) {
  const t0 = performance.now();
  for (let r = 0; r < N; r++) for (const line of lines) fn(line);
  const t1 = performance.now();
  console.log(`  ${label.padEnd(34)} ${((t1 - t0) / N).toFixed(3)} ms/iter`);
}

console.log("per-pass cost over 5627 lines:");
time("FILE_MARKER + HEADING", (l) => FILE_MARKER.test(l) || HEADING.test(l));
time("risk: toUpperCase + includes", hasRiskWordViaUpper);
time("risk: single regex", hasRiskWordViaSingleRegex);
time("COMMENT_LINE", (l) => COMMENT_LINE.test(l));
time("CONTROL_FLOW", (l) => CONTROL_FLOW.test(l));
time("SECURITY_WORDS", (l) => SECURITY_WORDS.test(l));
time("STRUCTURE", (l) => STRUCTURE.test(l));
time("CODE_LIKE", (l) => CODE_LIKE.test(l));
time("full compressSubject", () => compressSubject(lines.join("\n")));
