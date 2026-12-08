import * as fs from "node:fs";

/**
 * Minimal KEY=VALUE reader for `.env.local`.
 *
 * Rules:
 * - blank lines and `#` comments are ignored, as are lines without "="
 * - key/value split on the first "=", both trimmed
 * - surrounding quote characters are stripped (all leading/trailing quotes)
 * - entries containing "<" are treated as unfilled placeholders and skipped
 * - an existing key in `env` is never overwritten (first definition wins)
 * - a UTF-8 BOM is tolerated
 */
export function loadEnvFileInto(env: Record<string, string>, path: string): void {
  let text: string;
  try {
    text = fs.readFileSync(path, "utf-8");
  } catch {
    return;
  }
  if (text.startsWith("\uFEFF")) {
    text = text.slice(1);
  }
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) {
      continue;
    }
    const eq = line.indexOf("=");
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    value = stripAll(value, '"');
    value = stripAll(value, "'");
    if (!key || !value || key.includes("<") || value.includes("<")) {
      continue;
    }
    if (!(key in env)) {
      env[key] = value;
    }
  }
}

/** Python-style str.strip(chars): remove every leading/trailing char in `chars`. */
function stripAll(value: string, chars: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && chars.includes(value[start]!)) {
    start++;
  }
  while (end > start && chars.includes(value[end - 1]!)) {
    end--;
  }
  return value.slice(start, end);
}
