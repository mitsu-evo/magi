/**
 * Extracts the first complete JSON object from model output.
 *
 * Strategy: take the slice from the first "{" to the last "}" (models
 * sometimes wrap JSON in prose or code fences), then parse it strictly and
 * accept only a plain object. Anything else yields null, which callers treat
 * as a unit failure rather than silently guessing.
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
