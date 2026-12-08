import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertSecureBaseUrl,
  chatCompletion,
  listModels,
  sanitizeErrorBody,
} from "../src/providers/openaiCompatible.js";
import { chatResponse, stubFetch, TEST_ALLOWED_HOSTS } from "../test/helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assertSecureBaseUrl (finding: arbitrary host)", () => {
  it("accepts allow-listed https endpoints", () => {
    expect(() => assertSecureBaseUrl("https://api.example.test/v1", ["example.test"])).not.toThrow();
  });

  it("rejects hosts that are not on the allow-list", () => {
    expect(() => assertSecureBaseUrl("https://attacker.example.test/v1")).toThrowError(
      /baseUrl host is not allowed/,
    );
  });

  it("accepts the built-in provider hosts", () => {
    expect(() => assertSecureBaseUrl("https://opencode.ai/inference/go/v1")).not.toThrow();
    expect(() => assertSecureBaseUrl("https://api.commandcode.ai/provider/v1")).not.toThrow();
  });

  it("accepts http only for loopback", () => {
    expect(() => assertSecureBaseUrl("http://localhost:11434/v1")).not.toThrow();
    expect(() => assertSecureBaseUrl("http://127.0.0.1:8080/v1")).not.toThrow();
    expect(() => assertSecureBaseUrl("http://attacker.test/v1", ["attacker.test"])).toThrowError(
      /baseUrl must be https/,
    );
  });

  it("rejects .localhost as a plaintext exception", () => {
    expect(() => assertSecureBaseUrl("http://evil.localhost/v1")).toThrowError(/not allowed|https/);
  });

  it("rejects unparseable baseUrls and non-http protocols", () => {
    expect(() => assertSecureBaseUrl("not a url")).toThrowError(/invalid baseUrl/);
    expect(() => assertSecureBaseUrl("ftp://opencode.ai/x")).toThrowError(/https/);
  });
});

describe("chatCompletion reasoning effort", () => {
  const base = {
    baseUrl: "https://opencode.ai/inference/go/v1",
    apiKey: "k",
    model: "m",
    system: "s",
    user: "u",
    maxTokens: 100,
    timeoutMs: 5_000,
    allowedHosts: TEST_ALLOWED_HOSTS,
  };

  it("sends reasoning_effort when the unit asks for one", async () => {
    const { calls } = stubFetch(() => chatResponse({ ok: 1 }));
    await chatCompletion({ ...base, reasoningEffort: "high" });
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("high");
  });

  it("omits reasoning_effort for default/unset", async () => {
    const { calls } = stubFetch(() => chatResponse({ ok: 1 }));
    await chatCompletion({ ...base });
    await chatCompletion({ ...base, reasoningEffort: "default" });
    for (const call of calls) {
      const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
      expect("reasoning_effort" in body).toBe(false);
    }
  });

  it("drops reasoning_effort for providers not verified to accept it", async () => {
    const { calls } = stubFetch(() => chatResponse({ ok: 1 }));
    await chatCompletion({
      ...base,
      baseUrl: "https://example.test/v1",
      allowedHosts: ["example.test"],
      reasoningEffort: "high",
    });
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect("reasoning_effort" in body).toBe(false);
  });

  it("maps max to high because providers do not accept max", async () => {
    const { calls } = stubFetch(() => chatResponse({ ok: 1 }));
    await chatCompletion({ ...base, reasoningEffort: "max" });
    const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("high");
  });
});

describe("listModels", () => {
  const base = {
    baseUrl: "https://opencode.ai/inference/go/v1",
    apiKey: "k",
    allowedHosts: ["opencode.ai"],
  };

  it("parses the OpenAI {data:[{id}]} shape and de-duplicates", async () => {
    const { calls } = stubFetch(
      () =>
        new Response(
          JSON.stringify({ data: [{ id: "b-model" }, { id: "a-model" }, { id: "a-model" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    const ids = await listModels(base);
    expect(ids).toEqual(["a-model", "b-model"]);
    expect(calls[0]!.url).toBe("https://opencode.ai/inference/go/v1/models");
  });

  it("tolerates a bare array response", async () => {
    stubFetch(() => new Response(JSON.stringify(["x", "y"]), { status: 200 }));
    expect(await listModels(base)).toEqual(["x", "y"]);
  });

  it("surfaces an HTTP error instead of pretending the list is empty", async () => {
    stubFetch(() => new Response("nope", { status: 500, statusText: "Server Error" }));
    await expect(listModels(base)).rejects.toThrow(/HTTP 500/);
  });
});

describe("sanitizeErrorBody (MAGI review finding #7)", () => {
  it("masks Bearer tokens, sk- keys, and long opaque tokens", () => {
    const raw =
      "error for key Bearer opencode_live_0123456789abcdef and sk-1234567890abcdef1234 " +
      "with token 0123456789abcdef0123456789abcd";
    const masked = sanitizeErrorBody(raw);
    expect(masked).not.toContain("opencode_live_0123456789abcdef");
    expect(masked).not.toContain("sk-1234567890abcdef1234");
    expect(masked).toContain("Bearer ***");
    expect(masked).toContain("sk-***");
    expect(masked).toContain("***");
  });

  it("keeps short human-readable error text intact", () => {
    expect(sanitizeErrorBody("model not found: foo-bar-baz")).toBe(
      "model not found: foo-bar-baz",
    );
  });

  it("is applied to HTTP error responses (401 body with key)", async () => {
    stubFetch(() =>
      new Response(
        "invalid api key: sk-0123456789abcdef0123456789",
        { status: 401 },
      ),
    );
    await expect(
      chatCompletion({
        baseUrl: "https://opencode.ai/inference/go/v1",
        apiKey: "k",
        model: "m",
        system: "s",
        user: "u",
        maxTokens: 10,
        timeoutMs: 1000,
      }),
    ).rejects.toThrowError(/HTTP 401.*invalid api key: sk-\*\*\*/s);
  });
});

describe("chatCompletion fail-safe checks", () => {
  const baseOptions = {
    baseUrl: "https://opencode.ai/inference/openai/v1",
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
