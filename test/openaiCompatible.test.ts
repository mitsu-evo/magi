import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSecureBaseUrl,
  chatCompletion,
} from "../src/providers/openaiCompatible.js";
import { chatResponse, stubFetch } from "../test/helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assertSecureBaseUrl (MAGI review finding #2)", () => {
  it("accepts https endpoints", () => {
    expect(() => assertSecureBaseUrl("https://api.example.test/v1")).not.toThrow();
  });

  it("accepts http only for localhost endpoints", () => {
    expect(() => assertSecureBaseUrl("http://localhost:11434/v1")).not.toThrow();
    expect(() => assertSecureBaseUrl("http://127.0.0.1:8080/v1")).not.toThrow();
    expect(() => assertSecureBaseUrl("http://mypc.localhost:8080/v1")).not.toThrow();
  });

  it("rejects plain http remote endpoints", () => {
    expect(() => assertSecureBaseUrl("http://attacker.example.test/v1")).toThrowError(
      /baseUrl must be https/,
    );
    expect(() => assertSecureBaseUrl("http://10.0.0.5/v1")).toThrowError(/baseUrl must be https/);
  });

  it("rejects unparseable baseUrls", () => {
    expect(() => assertSecureBaseUrl("not a url")).toThrowError(/invalid baseUrl/);
  });

  it("rejects ftp and other protocols", () => {
    expect(() => assertSecureBaseUrl("ftp://files.example.test")).toThrowError(/baseUrl must be https/);
  });
});

describe("chatCompletion fail-safe checks", () => {
  const baseOptions = {
    baseUrl: "https://unit.test/v1",
    apiKey: "k",
    model: "m",
    system: "s",
    user: "u",
    maxTokens: 100,
    timeoutMs: 1000,
  };

  it("throws on empty content without reasoning (finding #4)", async () => {
    stubFetch(() => chatResponse("", "length"));
    await expect(chatCompletion(baseOptions)).rejects.toThrowError(
      /empty content \(finish_reason=length\)/,
    );
  });

  it("throws on empty content with reasoning and explains the budget (finding #4)", async () => {
    stubFetch(() =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: "", reasoning_content: "推論だけ流れた" },
              finish_reason: "length",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await expect(chatCompletion(baseOptions)).rejects.toThrowError(
      /empty content.*reasoning_content spent 7 chars.*Increase maxTokens/s,
    );
  });

  it("throws on http baseUrls before any fetch (finding #2)", async () => {
    const { fetchMock } = stubFetch(() => chatResponse("x"));
    await expect(
      chatCompletion({ ...baseOptions, baseUrl: "http://attacker.test/v1" }),
    ).rejects.toThrowError(/baseUrl must be https/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
