import { describe, expect, it } from "vitest";
import { createMagiServer } from "../src/mcp/tools.js";
import { updateEnvFileKeys } from "../src/core/config.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const fakeConfigs = {
  MELCHIOR: { baseUrl: "https://opencode.ai/inference/openai/v1", apiKey: "k", model: "m1", maxTokens: 100, jsonMode: true },
  BALTHASAR: { baseUrl: "https://opencode.ai/inference/go/v1", apiKey: "k", model: "m2", maxTokens: 100, jsonMode: true },
  CASPER: { baseUrl: "https://opencode.ai/inference/openai/v1", apiKey: "k", model: "m3", maxTokens: 100, jsonMode: true },
};

async function callTool(server: Awaited<ReturnType<typeof createConnected>>, name: string, args: Record<string, unknown>) {
  const result = await server.client.callTool({ name, arguments: args });
  return JSON.parse(result.content[0].text);
}

async function createConnected(envFilePath: string) {
  const server = createMagiServer({
    loadConfigs: async () => fakeConfigs,
    configRuntime: { reload: () => undefined, envFilePath },
  });
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  return { server, client };
}

describe("magi_config tool", () => {
  it("show returns masked config with no key values", async () => {
    const { client } = await createConnected("Z:/missing/.env.local");
    const payload = await callTool({ client } as never, "magi_config", { action: "show" });
    expect(payload.units.MELCHIOR.model).toBe("m1");
    expect(payload.units.MELCHIOR.apiKey).toBe("configured");
    expect(JSON.stringify(payload)).not.toContain('"k"');
  });

  it("set writes a non-secret key and reloads", async () => {
    const file = path.join(os.tmpdir(), `magi-config-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_MODEL=old-model\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_MODEL",
        value: "new-model",
      });
      expect(payload.changed).toContain("MELCHIOR_MODEL");
      expect(fs.readFileSync(file, "utf-8")).toContain("MELCHIOR_MODEL=new-model");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("set preserves comments and other lines", async () => {
    const file = path.join(os.tmpdir(), `magi-config-${Date.now()}.env`);
    fs.writeFileSync(file, "# my keys\nCASPER_MAX_TOKENS=1600\n# keep me\n", "utf-8");
    try {
      const connected = await createConnected(file);
      await callTool(connected, "magi_config", { action: "set", key: "CASPER_MAX_TOKENS", value: "8000" });
      const text = fs.readFileSync(file, "utf-8");
      expect(text).toContain("# my keys");
      expect(text).toContain("# keep me");
      expect(text).toContain("CASPER_MAX_TOKENS=8000");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("refuses to write API keys through model context", async () => {
    const file = path.join(os.tmpdir(), `magi-config-${Date.now()}.env`);
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_API_KEY",
        value: "sk-leak",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("refusing to write secret");
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  });

  it("rejects unknown keys", async () => {
    const connected = await createConnected("Z:/missing/.env.local");
    const payload = await callTool(connected, "magi_config", { action: "set", key: "MELCHIOR_COLOR", value: "blue" });
    expect(payload.error).toBe("invalid_arguments");
    expect(payload.message).toContain("not configurable");
  });

  it("validates MAX_TOKENS range", async () => {
    const connected = await createConnected("Z:/missing/.env.local");
    const payload = await callTool(connected, "magi_config", {
      action: "set",
      key: "CASPER_MAX_TOKENS",
      value: "99999999",
    });
    expect(payload.error).toBe("invalid_arguments");
    expect(payload.message).toContain("MAX_TOKENS");
  });
});

describe("updateEnvFileKeys", () => {
  it("appends missing keys", () => {
    const file = path.join(os.tmpdir(), `magi-append-${Date.now()}.env`);
    fs.writeFileSync(file, "A=1\n", "utf-8");
    try {
      updateEnvFileKeys(file, { B: "2" });
      const text = fs.readFileSync(file, "utf-8");
      expect(text).toBe("A=1\nB=2\n");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("creates the file when missing", () => {
    const file = path.join(os.tmpdir(), `magi-create-${Date.now()}.env`);
    try {
      updateEnvFileKeys(file, { MELCHIOR_MODEL: "x" });
      expect(fs.readFileSync(file, "utf-8")).toBe("MELCHIOR_MODEL=x\n");
    } finally {
      fs.unlinkSync(file);
    }
  });
});
