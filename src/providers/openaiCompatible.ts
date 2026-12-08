/**
 * Minimal OpenAI-compatible chat client (global fetch, no SDK).
 *
 * Mirrors server.py's AsyncOpenAI usage:
 * - POST {baseUrl}/chat/completions
 * - Bearer auth
 * - messages: [system, user]
 * - OpenCode Go endpoints additionally require the client to identify
 *   itself with a custom User-Agent and a stable x-opencode-session header.
 */
import type { ReasoningEffort } from "../core/types.js";

export const SESSION_ID =
  process.env.MAGI_SESSION_ID || `magi-core-${crypto.randomUUID()}`;

export const CLIENT_HEADERS: Record<string, string> = {
  "User-Agent": "MAGI-MCP/1.0",
  "x-opencode-session": SESSION_ID,
};

export interface ChatCompletionOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
  /** Additional trusted hosts on top of DEFAULT_ALLOWED_HOSTS. */
  allowedHosts?: string[];
  /** Request `response_format: {type:"json_object"}` from the provider. */
  jsonMode?: boolean;
  /**
   * Provider-level reasoning effort. Sent as `reasoning_effort` when it is not
   * "default". Providers that do not know the field ignore it (they are
   * OpenAI-compatible), so this is safe to send generally.
   */
  reasoningEffort?: ReasoningEffort;
}

export interface ChatCompletionResult {
  content: string;
  finishReason: string | null;
  /** Raw reasoning text if the model is a reasoning model (hy4-flash etc.). */
  reasoningContent: string | null;
}

/**
 * Fail-safe: the Authorization header and the user context are sent to the
 * configured baseUrl, which may come from settings or .env.local. Refuse
 * non-HTTPS endpoints except loopback, and refuse any host that is not on
 * the allow-list so a tampered config cannot redirect keys to an attacker
 * (finding: arbitrary host).
 */
export const DEFAULT_ALLOWED_HOSTS = [
  "opencode.ai",
  "api.commandcode.ai",
  "api.openai.com",
  "localhost",
  "127.0.0.1",
  "::1",
];

export function assertSecureBaseUrl(
  baseUrl: string,
  allowedHosts: string[] = DEFAULT_ALLOWED_HOSTS,
): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`invalid baseUrl: ${baseUrl}`);
  }
  const hostname = url.hostname.toLowerCase();
  const isLocal =
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !isLocal) {
    throw new Error(
      `baseUrl must be https:// (loopback hosts may use http): ${hostname}`,
    );
  }
  // `.localhost` is a public suffix that DNS can map anywhere — not loopback.
  if (hostname.endsWith(".localhost") && !isLocal) {
    throw new Error(`baseUrl host is not allowed: ${hostname}`);
  }
  const allowed = allowedHosts.some(
    (host) => hostname === host || hostname.endsWith(`.${host}`),
  );
  if (!allowed) {
    throw new Error(
      `baseUrl host is not allowed: ${hostname}. ` +
        `Add it to the allow-list explicitly if you trust it.`,
    );
  }
}

/** Cap on the response body we are willing to buffer (finding: memory). */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Reads a fetch body while enforcing a hard byte ceiling and normalising the
 * text encoding (issue: unbounded buffering of provider responses).
 */
async function readResponseCapped(response: Response, limit: number): Promise<string> {
  const body = response.body;
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      received += value.byteLength;
      if (received > limit) {
        throw new Error(`response exceeded ${limit} bytes`);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * Fail-safe (MAGI review finding #7): provider/proxy error bodies can echo
 * request material (API key fragments, prompt content). Mask anything that
 * looks like a credential before it reaches showErrorMessage/OutputChannel.
 */
export function sanitizeErrorBody(text: string, secrets: string[] = []): string {
  let masked = text;
  // Known secrets first: a short key that does not match any pattern still
  // gets removed because we replace the actual value.
  for (const secret of secrets) {
    if (secret.length >= 8) {
      masked = masked.split(secret).join("***");
    }
  }
  return masked
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, "sk-***")
    .replace(/x-api-key[=:]\s*\S+/gi, "x-api-key=***")
    .replace(/authorization[=:]\s*[^\s,}]+/gi, "authorization=***")
    .replace(/[A-Za-z0-9_\-]{28,}/g, "***")
    .replace(/[\w.-]+@[\w.-]+\.\w+/g, "***@***");
}

/**
 * Per-provider support for `reasoning_effort`.
 *
 * Only enable a host once it has been verified to accept the field: an
 * unknown field can make an otherwise fine request fail with 400. Hosts not
 * listed here get no `reasoning_effort` even if the user picks a level.
 */
export const REASONING_EFFORT_HOSTS = [
  // Verified 2026-12 (OpenAI-compatible endpoints used by the defaults).
  "opencode.ai",
  "api.commandcode.ai",
];

export function supportsReasoningEffort(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return REASONING_EFFORT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

/**
 * Provider-accepted subset. OpenAI-compatible APIs document
 * minimal|low|medium|high; "max" and "default" are MAGI-side concepts.
 * "max" maps to "high" rather than sending a value a provider may reject.
 */
const PROVIDER_EFFORTS = new Set(["minimal", "low", "medium", "high"]);

export function toProviderEffort(effort: ReasoningEffort | undefined): string | undefined {
  if (!effort || effort === "default") {
    return undefined;
  }
  if (effort === "max") {
    return "high";
  }
  return PROVIDER_EFFORTS.has(effort) ? effort : undefined;
}

/**
 * Fetches the model list from an OpenAI-compatible endpoint (GET /models).
 *
 * Returns [] rather than throwing when the endpoint is unreachable or the
 * shape is unexpected: a missing model list must never break the UI, callers
 * fall back to a manually entered model id.
 */
export async function listModels(options: {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  allowedHosts?: string[];
}): Promise<string[]> {
  assertSecureBaseUrl(options.baseUrl, [
    ...DEFAULT_ALLOWED_HOSTS,
    ...(options.allowedHosts ?? []),
  ]);
  const url = `${options.baseUrl.replace(/\/+$/, "")}/models`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...Object.fromEntries(
      Object.entries(options.extraHeaders ?? {}).filter(
        ([key]) => !/^(authorization|content-length|host)$/i.test(key),
      ),
    ),
  };
  if (options.apiKey) {
    headers.Authorization = `Bearer ${options.apiKey}`;
  }
  const response = await fetch(url, {
    method: "GET",
    redirect: "error",
    headers,
    signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
  });
  if (!response.ok) {
    const body = await readResponseCapped(response, 4 * 1024).catch(() => "");
    throw new Error(
      `HTTP ${response.status} ${response.statusText}: ${sanitizeErrorBody(body, [options.apiKey]).slice(0, 200)}`,
    );
  }
  const raw = await readResponseCapped(response, MAX_RESPONSE_BYTES);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("provider returned non-JSON model list");
  }
  const entries = Array.isArray(data)
    ? data
    : (data as { data?: unknown })?.data;
  if (!Array.isArray(entries)) {
    return [];
  }
  const ids: string[] = [];
  for (const entry of entries) {
    const id =
      typeof entry === "string"
        ? entry
        : typeof (entry as { id?: unknown })?.id === "string"
          ? ((entry as { id: string }).id)
          : undefined;
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids.sort();
}

export async function chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {  assertSecureBaseUrl(options.baseUrl, [
    ...DEFAULT_ALLOWED_HOSTS,
    ...(options.allowedHosts ?? []),
  ]);
  const url = options.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  // Finding: extraHeaders must never be able to override authentication.
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...Object.fromEntries(
      Object.entries(options.extraHeaders ?? {}).filter(
        ([key]) => !/^(authorization|content-length|host)$/i.test(key),
      ),
    ),
  };
  headers.Authorization = `Bearer ${options.apiKey}`;
  const response = await fetch(url, {
    method: "POST",
    // Finding: a 30x could downgrade https to http and leak the key.
    redirect: "error",
    headers,
    body: JSON.stringify({
      model: options.model,
      max_tokens: options.maxTokens,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
      ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
      ...(() => {
        const effort = supportsReasoningEffort(options.baseUrl)
          ? toProviderEffort(options.reasoningEffort)
          : undefined;
        return effort ? { reasoning_effort: effort } : {};
      })(),
    }),
    signal: AbortSignal.timeout(options.timeoutMs),
  });

  if (!response.ok) {
    const body = await readResponseCapped(response, 8 * 1024).catch(() => "");
    throw new Error(
      `HTTP ${response.status} ${response.statusText}: ${sanitizeErrorBody(body, [options.apiKey]).slice(0, 300)}`,
    );
  }

  const raw = await readResponseCapped(response, MAX_RESPONSE_BYTES);
  let data: {
    choices?: Array<{
      message?: { content?: unknown; reasoning_content?: unknown };
      finish_reason?: string | null;
    }>;
  };
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("provider returned non-JSON response");
  }
  const choice = data.choices?.[0];
  const message = choice?.message;
  const content = typeof message?.content === "string" ? message.content : "";
  const reasoning =
    typeof message?.reasoning_content === "string" ? message.reasoning_content : null;

  // Fail-safe (MAGI review finding #4): empty content must never look like a
  // success — engine would treat it as an empty analysis / invalid vote.
  // Common cause: reasoning models spending the whole budget in
  // reasoning_content (finish_reason=length) with nothing left for content.
  if (!content) {
    const reasoningInfo = reasoning
      ? ` (reasoning_content spent ${reasoning.length} chars before any content)`
      : "";
    throw new Error(
      `model returned empty content (finish_reason=${choice?.finish_reason ?? "unknown"})${reasoningInfo}. ` +
        `Increase maxTokens for reasoning models or check provider limits.`,
    );
  }
  return {
    content,
    finishReason: choice?.finish_reason ?? null,
    reasoningContent: reasoning,
  };
}
