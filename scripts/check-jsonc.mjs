/**
 * Validates the JSONC config used by OpenCode (comments + trailing commas).
 *
 *   node scripts/check-jsonc.mjs <path-to-opencode.jsonc>
 */
import * as fs from "node:fs";

const target = process.argv[2];
if (!target) {
  console.error("usage: node scripts/check-jsonc.mjs <file.jsonc>");
  process.exit(2);
}

const text = fs.readFileSync(target, "utf-8");

// Strip line/block comments while respecting string literals, then drop
// trailing commas, so we can verify structure with JSON.parse.
let out = "";
let inString = false;
let quote = "";
let inLine = false;
let inBlock = false;

for (let i = 0; i < text.length; i++) {
  const c = text[i];
  const next = text[i + 1];

  if (inLine) {
    if (c === "\n") {
      inLine = false;
      out += c;
    }
    continue;
  }
  if (inBlock) {
    if (c === "*" && next === "/") {
      inBlock = false;
      i++;
    }
    continue;
  }
  if (inString) {
    out += c;
    if (c === "\\") {
      out += text[++i] ?? "";
      continue;
    }
    if (c === quote) inString = false;
    continue;
  }
  if (c === '"' || c === "'") {
    inString = true;
    quote = c;
    out += c;
    continue;
  }
  if (c === "/" && next === "/") {
    inLine = true;
    i++;
    continue;
  }
  if (c === "/" && next === "*") {
    inBlock = true;
    i++;
    continue;
  }
  out += c;
}

out = out.replace(/,(\s*[}\]])/g, "$1");

try {
  const parsed = JSON.parse(out);
  console.log("VALID jsonc");
  console.log("mcp.servers.magi =", JSON.stringify(parsed.mcp?.servers?.magi));
  console.log(
    "other servers =",
    Object.keys(parsed.mcp?.servers ?? {}).join(", "),
  );
} catch (error) {
  console.error("INVALID:", error.message);
  process.exit(1);
}
