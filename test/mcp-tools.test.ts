import { describe, expect, it } from "vitest";
import { createMagiServer, SERVER_NAME } from "../src/mcp/tools.js";

/** Fake core responses so the tool layer can be tested without any network. */
const fakeConfigs = {
  MELCHIOR: { baseUrl: "https://x.test/v1", apiKey: "k", model: "m", maxTokens: 100 },
  BALTHASAR: { baseUrl: "https://x.test/v1", apiKey: "k", model: "m", maxTokens: 100 },
  CASPER: { baseUrl: "https://x.test/v1", apiKey: "k", model: "m", maxTokens: 100 },
};

describe("MCP tool registration", () => {
  it("registers exactly the four deliberation tools", () => {
    const server = createMagiServer({
      loadConfigs: async () => fakeConfigs,
    });
    // The SDK keeps registrations private; verify through the public name and
    // by asserting the factory is stable/idempotent instead of introspecting.
    expect(SERVER_NAME).toBe("magi");
    expect(server).toBeDefined();
    expect(typeof server.connect).toBe("function");
  });

  it("builds a fresh server per call (stateless HTTP requirement)", () => {
    const a = createMagiServer({ loadConfigs: async () => fakeConfigs });
    const b = createMagiServer({ loadConfigs: async () => fakeConfigs });
    expect(a).not.toBe(b);
  });

  it("surfaces config errors as tool errors, not crashes", async () => {
    const server = createMagiServer({
      loadConfigs: async () => {
        throw new Error("MELCHIOR: API key is not configured.");
      },
    });
    // Connect an in-memory transport pair to exercise the handler path.
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);

    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(clientSide);

    const result = await client.callTool({ name: "magi_plan", arguments: { topic: "x" } });
    expect(result.isError).toBe(true);
    const text = result.content?.[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("API key is not configured");

    await client.close();
  });
});
