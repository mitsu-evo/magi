import { vi } from "vitest";
import type { UnitConfig, UnitId } from "../src/core/types.js";

export const fakeConfig: UnitConfig = {
  baseUrl: "https://unit.test/v1",
  apiKey: "test-key",
  model: "test-model",
  maxTokens: 1600,
};

export function fakeConfigs(): Record<UnitId, UnitConfig> {
  return {
    MELCHIOR: { ...fakeConfig },
    BALTHASAR: { ...fakeConfig, baseUrl: "https://opencode.ai/inference/go/v1" },
    CASPER: { ...fakeConfig },
  };
}

export type FetchCall = { url: string; init: RequestInit };

export function stubFetch(handler: (call: FetchCall, index: number) => Response | Promise<Response>) {
  const calls: FetchCall[] = [];
  const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
    const call: FetchCall = { url: String(_url), init: init ?? {} };
    calls.push(call);
    return handler(call, calls.length - 1);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export function chatResponse(content: unknown, finishReason = "stop"): Response {
  const contentText = typeof content === "string" ? content : JSON.stringify(content);
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: contentText }, finish_reason: finishReason }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}
