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
}

export interface ChatCompletionResult {
  content: string;
  finishReason: string | null;
  /** Raw reasoning text if the model is a reasoning model (hy4-flash etc.). */
  reasoningContent: string | null;
}

/**
 * Fail-safe (MAGI review finding #2): the Authorization header and the user
 * context are sent to the configured baseUrl, which may come from
 * workspace settings or .env.local. Refuse non-HTTPS endpoints except for
 * explicitly local ones so a tampered/misconfigured baseUrl cannot leak
 * keys and code over plaintext HTTP.
 */
export function assertSecureBaseUrl(baseUrl: string): void {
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
    hostname === "127.0.0.1" ||
    hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !isLocal) {
    throw new Error(
      `baseUrl must be https:// (localhost is allowed to use http): ${baseUrl}`,
    );
  }
}

/**
 * Fail-safe (MAGI review finding #7): provider/proxy error bodies can echo
 * request material (API key fragments, prompt content). Mask anything that
 * looks like a credential before it reaches showErrorMessage/OutputChannel.
 */
export function sanitizeErrorBody(text: string): string {
  return text
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/sk-[A-Za-z0-9]{6,}/g, "sk-***")
    .replace(/x-api-key[=:]\s*\S+/gi, "x-api-key=***")
    .replace(/authorization[=:]\s*\S+/gi, "authorization=***")
    // long opaque tokens (>=28 chars) that could be leaked API keys
    .replace(/[A-Za-z0-9_\-]{28,}/g, "***");
}

export async function chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
  assertSecureBaseUrl(options.baseUrl);
  const url = options.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey}`,
      ...(options.extraHeaders ?? {}),
    },
    body: JSON.stringify({
      model: options.model,
      max_tokens: options.maxTokens,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: options.user },
      ],
    }),
    signal: AbortSignal.timeout(options.timeoutMs),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `HTTP ${response.status} ${response.statusText}: ${sanitizeErrorBody(body.slice(0, 300))}`,
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: unknown; reasoning_content?: unknown };
      finish_reason?: string | null;
    }>;
  };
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
