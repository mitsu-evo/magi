/**
 * JSON extraction with exact parity to magi-mcp/server.py `_extract_json`:
 *   JSON_BLOCK = re.compile(r"\{.*\}", re.DOTALL)   # first "{" .. last "}"
 *   json.loads(match) -> dict or None
 *
 * i.e. take the substring from the first "{" to the last "}", try to parse
 * it, and accept it only if it is a JSON object (not an array/scalar).
 * On parse failure the Python code returns None without retrying other
 * candidates — we do the same.
 */
export function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return null;
}
