/**
 * Robust JSON extraction for model output — fail-closed by design.
 *
 * Models are asked for a single JSON object, but in practice they return
 * fenced blocks, prose around the object, or an object cut off mid-way.
 *
 * The critical rule: a truncated or ambiguous reply must never be presented
 * as a clean result. Anything other than an exact, complete, top-level object
 * is flagged so callers can treat it as untrusted (review → not "ok",
 * veto → REJECT).
 *
 * Strategy:
 *   1. strip code fences
 *   2. if the whole text parses as a top-level object → trusted (repaired:false)
 *   3. otherwise find the FIRST `{` and its matching `}` (arrays included in
 *      depth tracking) and parse only that slice
 *        - complete and equal to the remaining text → trusted
 *        - complete but surrounded by prose       → trusted (extracted:true)
 *   4. otherwise repair a truncated tail by closing open containers, and
 *      flag repaired:true
 *   5. give up (null)
 */

export interface ParsedJson {
  value: Record<string, unknown>;
  /** True when the text had to be closed/repaired to parse. */
  repaired: boolean;
  /** True when the object was lifted out of surrounding prose. */
  extracted: boolean;
}

/** Remove a fenced code block wrapper if present (keeps inner content). */
function stripFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fenced ? fenced[1]! : text;
}

interface ScanResult {
  /** Index of the matching closing brace, or -1 when unterminated. */
  end: number;
  /** True when a string literal was still open at the end of input. */
  openString: boolean;
}

/**
 * Scans from `start` (which must be `{`) and tracks both `{}` and `[]` so a
 * node inside an array is never mistaken for the outer envelope.
 */
function scanObject(text: string, start: number): ScanResult {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        return { end: i, openString: false };
      }
      if (depth < 0) {
        // Unbalanced closer before the object finished: treat as unterminated.
        return { end: -1, openString: false };
      }
    }
  }
  return { end: -1, openString: inString };
}

/** Closes open containers after trimming an incomplete trailing token. */
function repairFrom(text: string, start: number, openString: boolean): string | null {
  let body = text.slice(start);

  if (openString) {
    // Cut back to the last completed member separator.
    const lastComma = body.lastIndexOf(",");
    const lastOpen = Math.max(body.lastIndexOf("{"), body.lastIndexOf("["));
    const cut = Math.max(lastComma, lastOpen);
    body = cut > 0 ? body.slice(0, cut) : "{";
  }

  // Recompute containers on the (possibly cut) body.
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of body) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") stack.pop();
  }

  let candidate = body;
  // A dangling `"key":` or trailing comma cannot be closed into valid JSON.
  candidate = candidate.replace(/,\s*$/, "").replace(/:\s*$/, ':"…"');
  if (/([{,]\s*"[^"]*")\s*$/.test(candidate)) {
    // e.g. `{"a":1,"b"` → drop the incomplete key.
    candidate = candidate.replace(/([{,]\s*"[^"]*")\s*$/, "");
  }
  candidate = candidate.replace(/,\s*$/, "");
  candidate = candidate + stack.reverse().map((c) => (c === "{" ? "}" : "]")).join("");

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return candidate;
    }
  } catch {
    // Fall through to null.
  }
  return null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseModelJson(text: string): ParsedJson | null {
  if (!text || !text.trim()) {
    return null;
  }
  const cleaned = stripFences(text).trim();

  // 1. The whole reply is the object.
  try {
    const direct = asObject(JSON.parse(cleaned));
    if (direct) {
      return { value: direct, repaired: false, extracted: false };
    }
  } catch {
    // Not a bare object; continue.
  }

  const start = cleaned.indexOf("{");
  if (start === -1) {
    return null;
  }

  // 2. First top-level object, arrays included in depth tracking.
  const scanned = scanObject(cleaned, start);
  if (scanned.end !== -1) {
    const slice = cleaned.slice(start, scanned.end + 1);
    const parsed = asObject(safeParse(slice));
    if (parsed) {
      const extracted = start > 0 || scanned.end < cleaned.length - 1;
      return { value: parsed, repaired: false, extracted };
    }
  }

  // 3. Repair a truncated tail; callers must treat this as untrusted.
  const repaired = repairFrom(cleaned, start, scanned.end === -1 && scanned.openString);
  if (repaired) {
    const parsed = asObject(safeParse(repaired));
    if (parsed) {
      return { value: parsed, repaired: true, extracted: true };
    }
  }
  return null;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Backwards-compatible helper: returns the object or null.
 * Prefer `parseModelJson` when the caller needs the trust flags.
 */
export function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  return parseModelJson(text)?.value ?? null;
}
