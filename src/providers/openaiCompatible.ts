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

export async function chatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResult> {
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
    throw new Error(`HTTP ${response.status} ${response.statusText}: ${body.slice(0, 500)}`);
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

  if (!content && reasoning) {
    throw new Error(
      `model returned only reasoning_content (${reasoning.length} chars) with empty content; ` +
        `finish_reason=${choice?.finish_reason}. Increase maxTokens for reasoning models.`,
    );
  }
  return {
    content,
    finishReason: choice?.finish_reason ?? null,
    reasoningContent: reasoning,
  };
}
