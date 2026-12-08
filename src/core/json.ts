/**
 * Robust JSON extraction for model output.
 *
 * Models are asked for a single JSON object, but in practice they return:
 *   - a fenced block (```json ... ```)
 *   - leading prose ("以下が結果です: { ... }")
 *   - trailing prose after the object
 *   - a truncated object (output budget exhausted mid-way)
 *
 * Strategy, in order:
 *   1. strip code fences, parse the whole text
 *   2. try every balanced {...} candidate (string- and escape-aware)
 *   3. repair a truncated tail by closing open strings/objects/arrays
 *   4. give up (callers treat null as a unit failure)
 *
 * Repair is bounded and conservative: it never invents content, only closes
 * what the model left open, and marks the object as partial so callers can
 * tell a repaired result from a complete one.
 */

export interface ParsedJson {
  value: Record<string, unknown>;
  /** True when the text had to be closed/repaired to parse. */
  repaired: boolean;
}

function stripFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? fenced[1]! : text;
}

/** Walk the text and yield every top-level balanced {...} candidate. */
function balancedCandidates(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("{", i);
    if (start === -1) break;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closed = false;
    for (let j = start; j < text.length; j++) {
      const ch = text[j]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          out.push(text.slice(start, j + 1));
          i = j + 1;
          closed = true;
          break;
        }
      }
    }
    if (!closed) {
      // Unterminated object: the rest of the text belongs to this candidate.
      i = start + 1;
    }
  }
  return out;
}

/**
 * Closes an unterminated JSON object. Removes a dangling key/value fragment
 * (e.g. `"detail": "cut off he`) before closing so the result stays valid.
 */
function repairTruncated(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;
  let body = text.slice(start);

  // Drop an unterminated string tail: everything after the last unescaped quote.
  let inString = false;
  let escaped = false;
  let lastStringStart = -1;
  const stack: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      lastStringStart = i;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      stack.pop();
    }
  }

  if (inString) {
    // Cut at the last complete value separator before the open string.
    const cut = Math.max(body.lastIndexOf(",", lastStringStart), body.lastIndexOf("{", lastStringStart));
    body = cut > 0 ? body.slice(0, cut) : body.slice(0, start + 1);
    stack.length = 0;
    for (const ch of body) {
      if (ch === "{") stack.push("{");
      else if (ch === "[") stack.push("[");
      else if (ch === "}") stack.pop();
      else if (ch === "]") stack.pop();
    }
  }

  // Trim a trailing comma and close the open containers.
  body = body.replace(/,\s*$/, "");
  const closers = stack
    .reverse()
    .map((ch) => (ch === "{" ? "}" : "]"))
    .join("");
  const candidate = body + closers;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseModelJson(text: string): ParsedJson | null {
  if (!text || !text.trim()) {
    return null;
  }
  const cleaned = stripFences(text).trim();

  // 1. whole text is the object
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { value: parsed as Record<string, unknown>, repaired: false };
    }
  } catch {
    // fall through
  }

  // 2. balanced candidates (last one wins: models often restate the answer)
  const candidates = balancedCandidates(cleaned);
  for (const candidate of candidates.reverse()) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { value: parsed as Record<string, unknown>, repaired: false };
      }
    } catch {
      // try the next candidate
    }
  }

  // 3. repair a truncated tail
  const repaired = repairTruncated(cleaned);
  if (repaired) {
    const parsed = JSON.parse(repaired);
    return { value: parsed as Record<string, unknown>, repaired: true };
  }
  return null;
}

/**
 * Backwards-compatible helper: returns the object or null. Prefer
 * `parseModelJson` when the caller wants to know about repair.
 */
export function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  return parseModelJson(text)?.value ?? null;
}
