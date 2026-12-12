import { describe, expect, it } from "vitest";
import { createMagiServer } from "../src/mcp/tools.js";
import type { ToolServerOptions } from "../src/mcp/tools.js";
import {
  configuredDefaultProfile,
  configuredDefaultProfiles,
  rawDefaultProfile,
  removeEnvFileKeys,
  resolveProfileName,
  updateEnvFileKeys,
} from "../src/core/config.js";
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

async function createConnected(
  envFilePath: string,
  overrides: Partial<ToolServerOptions> = {},
  runtimeOverrides: Partial<NonNullable<ToolServerOptions["configRuntime"]>> = {},
) {
  const server = createMagiServer({
    loadConfigs: async () => fakeConfigs,
    allowConfigWrite: true,
    ...overrides,
    configRuntime: {
      reload: () => undefined,
      envFilePath,
      resolveProfile: (profile) => resolveProfileName(profile, { env: {}, envFile: envFilePath }),
      defaultProfile: () => configuredDefaultProfile({ env: {}, envFile: envFilePath }),
      rawDefaultProfile: () => rawDefaultProfile({ env: {}, envFile: envFilePath }),
      defaultProfiles: () => configuredDefaultProfiles({ env: {}, envFile: envFilePath }),
      loadBaseConfigs: async () => fakeConfigs,
      env: () => ({}),
      ...runtimeOverrides,
    },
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

  it("preserves non-UTF8 (CP932) comments and CRLF when writing", async () => {
    const file = path.join(os.tmpdir(), `magi-config-cp932-${Date.now()}.env`);
    const cp932Comment = Buffer.from([0x93, 0xfa, 0x96, 0x7b]); // 日本 (Shift-JIS)
    const original = Buffer.concat([
      Buffer.from("MELCHIOR_MODEL=old\r\n# ", "latin1"),
      cp932Comment,
      Buffer.from("\r\n", "latin1"),
    ]);
    fs.writeFileSync(file, original);
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_MODEL",
        value: "new-model",
      });
      expect(payload.changed).toContain("MELCHIOR_MODEL");
      const bytes = fs.readFileSync(file);
      expect(bytes.includes(cp932Comment)).toBe(true);
      expect(bytes.includes(Buffer.from("MELCHIOR_MODEL=new-model", "latin1"))).toBe(true);
      expect(bytes.includes(Buffer.from("\r\n", "latin1"))).toBe(true);
    } finally {
      if (fs.existsSync(file)) fs.unlinkSync(file);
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

  it("rejects newline injection through config values", async () => {
    const file = path.join(os.tmpdir(), `magi-injection-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_MODEL=before\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_MODEL",
        value: "after\nMELCHIOR_API_KEY=leaked",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("newline-containing value");
      const text = fs.readFileSync(file, "utf-8");
      expect(text).toBe("MELCHIOR_MODEL=before\n");
      expect(text).not.toContain("leaked");
    } finally {
      fs.unlinkSync(file);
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

  it("lists registered profiles and the configured default", async () => {
    const file = path.join(os.tmpdir(), `magi-profiles-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash,balanced,frontier\nMAGI_PROFILE=balanced\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", { action: "profiles" });
      expect(payload.availableProfiles).toEqual(["flash", "balanced", "frontier"]);
      expect(payload.defaultProfile).toBe("balanced");
      expect(payload.profile).toBe("balanced");
      expect(payload.profiles).toHaveLength(3);
      expect(payload.profiles[0].units.MELCHIOR.model).toBeTruthy();
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("writes a profile-specific model without changing the base model", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-set-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=frontier\nMELCHIOR_MODEL=base-model\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        profile: "frontier",
        key: "MELCHIOR_MODEL",
        value: "frontier-model",
      });
      expect(payload.changed).toContain("MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL");
      expect(payload.profile).toBe("frontier");
      const text = fs.readFileSync(file, "utf-8");
      expect(text).toContain("MELCHIOR_MODEL=base-model");
      expect(text).toContain("MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=frontier-model");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("rejects an unregistered profile before writing anything", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-unknown-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMELCHIOR_MODEL=base-model\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        profile: "frontier",
        key: "MELCHIOR_MODEL",
        value: "frontier-model",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("unknown profile");
      expect(fs.readFileSync(file, "utf-8")).not.toContain("FRONTIER");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("deletes a profile API key without exposing it and resets its URL pair", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-secret-delete-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      [
        "MAGI_PROFILES=frontier",
        "MAGI_PROFILE=frontier",
        "MAGI_PROFILE_FRONTIER_MELCHIOR_BASE_URL=https://other.test/v1",
        "MAGI_PROFILE_FRONTIER_MELCHIOR_API_KEY=secret-value",
        "",
      ].join("\n"),
      "utf-8",
    );
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        profile: "frontier",
        key: "MELCHIOR_API_KEY",
        value: "",
      });
      expect(payload.removed).toEqual(
        expect.arrayContaining([
          "MAGI_PROFILE_FRONTIER_MELCHIOR_API_KEY",
          "MAGI_PROFILE_FRONTIER_MELCHIOR_BASE_URL",
        ]),
      );
      expect(JSON.stringify(payload)).not.toContain("secret-value");
      const text = fs.readFileSync(file, "utf-8");
      expect(text).not.toContain("FRONTIER_MELCHIOR_API_KEY");
      expect(text).not.toContain("FRONTIER_MELCHIOR_BASE_URL");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("protects every configured default when env shadows the file", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-shadow-default-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=prod,dev\nMAGI_PROFILE=prod\n", "utf-8");
    try {
      const connected = await createConnected(file, {}, {
        defaultProfiles: () => ["dev", "prod"],
      });
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILES",
        value: "dev",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("prod");
      expect(fs.readFileSync(file, "utf-8")).toContain("MAGI_PROFILES=prod,dev");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("changes the default only to a registered profile", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-default-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash,frontier\nMAGI_PROFILE=flash\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILE",
        value: "frontier",
      });
      expect(payload.defaultProfile).toBe("frontier");
      expect(fs.readFileSync(file, "utf-8")).toContain("MAGI_PROFILE=frontier");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("requires direct editing for a profile endpoint and its secret pair", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-url-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=frontier\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        profile: "frontier",
        key: "MELCHIOR_BASE_URL",
        value: "https://other.test/v1",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("profile BASE_URL");
      expect(payload.message).toContain("MAGI_PROFILE_FRONTIER_MELCHIOR_API_KEY");
      expect(fs.readFileSync(file, "utf-8")).not.toContain("other.test");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("writes to the active default profile unless target:base is explicit", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-active-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      "MAGI_PROFILES=frontier\nMAGI_PROFILE=frontier\nMELCHIOR_MODEL=base-model\n",
      "utf-8",
    );
    try {
      const connected = await createConnected(file, {}, {
        loadBaseConfigs: async () => ({
          ...fakeConfigs,
          MELCHIOR: { ...fakeConfigs.MELCHIOR, model: "base-resolved" },
        }),
      });
      const active = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_MODEL",
        value: "frontier-model",
      });
      expect(active.target).toMatchObject({ kind: "profile", profile: "frontier" });
      expect(fs.readFileSync(file, "utf-8")).toContain(
        "MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=frontier-model",
      );

      const base = await callTool(connected, "magi_config", {
        action: "set",
        target: "base",
        key: "MELCHIOR_MODEL",
        value: "new-base-model",
      });
      expect(base.target).toMatchObject({ kind: "base", profile: "legacy" });
      expect(base.units.MELCHIOR.model).toBe("base-resolved");
      expect(fs.readFileSync(file, "utf-8")).toContain("MELCHIOR_MODEL=new-base-model");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("rejects writes shadowed by a process environment variable", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-shadow-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=frontier\nMAGI_PROFILE=frontier\n", "utf-8");
    try {
      const connected = await createConnected(file, {}, {
        env: () => ({ MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL: "from-env" }),
      });
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        profile: "frontier",
        key: "MELCHIOR_MODEL",
        value: "frontier-model",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(payload.message).toContain("shadows .env.local");
      expect(fs.readFileSync(file, "utf-8")).not.toContain("frontier-model");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("repairs an unregistered default profile through magi_config", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-repair-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMAGI_PROFILE=frontier\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const before = await callTool(connected, "magi_config", { action: "profiles" });
      expect(before.defaultProfileError).toContain("unknown profile");
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILES",
        value: "flash,frontier",
      });
      expect(payload.changed).toContain("MAGI_PROFILES");
      expect(payload.defaultProfile).toBe("frontier");
      expect(fs.readFileSync(file, "utf-8")).toContain("MAGI_PROFILES=flash,frontier");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("keeps profiles diagnostic when MAGI_PROFILES is malformed", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-bad-registry-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash,BAD NAME\nMAGI_PROFILE=flash\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", { action: "profiles" });
      expect(payload.registryError).toContain("invalid profile");
      expect(payload.availableProfiles).toEqual([]);
      expect(payload.profiles[0].name).toBe("<invalid MAGI_PROFILES>");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("explains how to repair an invalid-shape default profile", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-bad-default-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMAGI_PROFILE=Bad-Name\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const blocked = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILES",
        value: "flash",
      });
      expect(blocked.error).toBe("invalid_arguments");
      expect(blocked.message).toContain("MAGI_PROFILE has an invalid name");

      const cleared = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILE",
        value: "",
      });
      expect(cleared.removed).toContain("MAGI_PROFILE");
      expect(fs.readFileSync(file, "utf-8")).not.toMatch(/^MAGI_PROFILE=/m);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("reports actual changes and removals rather than assuming them", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-idempotent-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      "MAGI_PROFILES=flash\nMAGI_PROFILE=flash\nMAGI_PROFILE_FLASH_MELCHIOR_MODEL=same\n",
      "utf-8",
    );
    try {
      const connected = await createConnected(file);
      const unchanged = await callTool(connected, "magi_config", {
        action: "set",
        profile: "flash",
        key: "MELCHIOR_MODEL",
        value: "same",
      });
      expect(unchanged.changed).toEqual([]);
      expect(unchanged.note).toContain("既に同じ");

      const absent = await callTool(connected, "magi_config", {
        action: "set",
        target: "base",
        key: "MELCHIOR_MODEL",
        value: "",
      });
      expect(absent.removed).toEqual([]);
      expect(absent.note).toContain("存在しません");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("removes MAGI_PROFILE to restore the legacy configuration", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-reset-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMAGI_PROFILE=flash\n", "utf-8");
    try {
      const connected = await createConnected(file);
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MAGI_PROFILE",
        value: "",
      });
      expect(payload.removed).toContain("MAGI_PROFILE");
      expect(payload.profile).toBe("legacy");
      expect(fs.readFileSync(file, "utf-8")).not.toMatch(/^MAGI_PROFILE=/m);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("disables config mutations when the transport is read-only", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-readonly-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_MODEL=base-model\n", "utf-8");
    try {
      const connected = await createConnected(file, { allowConfigWrite: false });
      for (const action of ["set", "reload"]) {
        const payload = await callTool(connected, "magi_config", {
          action,
          key: "MELCHIOR_MODEL",
          value: "must-not-write",
        });
        expect(payload.error).toBe("invalid_arguments");
        expect(payload.message).toContain("config writes are disabled");
      }
      expect(fs.readFileSync(file, "utf-8")).toBe("MELCHIOR_MODEL=base-model\n");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("surfaces provenance lookup errors instead of hiding them", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-source-error-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMAGI_PROFILE=flash\n", "utf-8");
    try {
      const connected = await createConnected(file, {}, {
        origins: () => {
          throw new Error("source lookup failed");
        },
      });
      const payload = await callTool(connected, "magi_config", { action: "show" });
      expect(payload.sourcesError).toContain("source lookup failed");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("defaults config writes to disabled when the embedding forgets the flag", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-fail-closed-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_MODEL=before\n", "utf-8");
    try {
      const connected = await createConnected(file, { allowConfigWrite: undefined });
      const payload = await callTool(connected, "magi_config", {
        action: "set",
        key: "MELCHIOR_MODEL",
        value: "after",
      });
      expect(payload.error).toBe("invalid_arguments");
      expect(fs.readFileSync(file, "utf-8")).toContain("MELCHIOR_MODEL=before");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("reports where each effective setting came from", async () => {
    const file = path.join(os.tmpdir(), `magi-profile-sources-${Date.now()}.env`);
    fs.writeFileSync(file, "MAGI_PROFILES=flash\nMAGI_PROFILE=flash\n", "utf-8");
    const origin = "profile_file" as const;
    const fallback = "base_env" as const;
    try {
      const connected = await createConnected(file, {}, {
        origins: () => ({
          MELCHIOR: { apiKey: fallback, baseUrl: fallback, model: origin, maxTokens: "default", jsonMode: "default" },
          BALTHASAR: { apiKey: fallback, baseUrl: fallback, model: origin, maxTokens: "default", jsonMode: "default" },
          CASPER: { apiKey: fallback, baseUrl: fallback, model: origin, maxTokens: "default", jsonMode: "default" },
        }),
      });
      const payload = await callTool(connected, "magi_config", { action: "show" });
      expect(payload.units.MELCHIOR.sources).toMatchObject({
        model: "profile_file",
        maxTokens: "default",
      });
      expect(JSON.stringify(payload)).not.toContain('"k"');
    } finally {
      fs.unlinkSync(file);
    }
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

  it("writes through a symlink without replacing the link", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "magi-symlink-"));
    const target = path.join(dir, "target.env");
    const link = path.join(dir, "link.env");
    fs.writeFileSync(target, "MELCHIOR_MODEL=before\n", "utf-8");
    try {
      try {
        fs.symlinkSync(target, link, "file");
      } catch {
        return; // Symlink creation can be disabled on Windows.
      }
      updateEnvFileKeys(link, { MELCHIOR_MODEL: "after" });
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.readFileSync(target, "utf-8")).toContain("MELCHIOR_MODEL=after");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when another writer holds the config lock", () => {
    const file = path.join(os.tmpdir(), `magi-lock-${Date.now()}.env`);
    const lock = `${file}.magi.lock`;
    fs.writeFileSync(file, "MELCHIOR_MODEL=before\n", "utf-8");
    fs.writeFileSync(lock, "other-process\n", "utf-8");
    try {
      expect(() => updateEnvFileKeys(file, { MELCHIOR_MODEL: "after" })).toThrow(
        /locked by another writer/,
      );
      expect(fs.readFileSync(file, "utf-8")).toContain("MELCHIOR_MODEL=before");
    } finally {
      fs.rmSync(file, { force: true });
      fs.rmSync(lock, { force: true });
    }
  });

  it("removes only the requested keys and preserves comments", () => {
    const file = path.join(os.tmpdir(), `magi-remove-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      "# keep\nMELCHIOR_MODEL=x\nMAGI_PROFILE=flash\nCASPER_MODEL=y\n",
      "utf-8",
    );
    try {
      const result = removeEnvFileKeys(file, ["MAGI_PROFILE"]);
      expect(result.removed).toEqual(["MAGI_PROFILE"]);
      const text = fs.readFileSync(file, "utf-8");
      expect(text).toContain("# keep");
      expect(text).toContain("MELCHIOR_MODEL=x");
      expect(text).toContain("CASPER_MODEL=y");
      expect(text).not.toContain("MAGI_PROFILE=");
    } finally {
      fs.unlinkSync(file);
    }
  });
});
