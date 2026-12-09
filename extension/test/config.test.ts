import { describe, expect, it } from "vitest";
import { resolveApiKeyForUrl, resolveUnitConfigs, SECRET_KEYS } from "../src/config.js";
import type { SettingsReader } from "../src/config.js";
import { DEFAULT_MODEL } from "../../src/core/config.js";

const MISSING_ENV_FILE = "Z:/definitely/missing/.env.local";

function reader(map: Record<string, unknown>): SettingsReader {
  return { get: (section: string) => map[section] as never };
}

function secretStore(map: Record<string, string>) {
  return {
    get: async (key: string) => map[key],
  };
}

describe("resolveUnitConfigs", () => {
  it("resolves all units from secrets with defaults + settings overrides", async () => {
    const config = await resolveUnitConfigs(
      reader({
        envFile: MISSING_ENV_FILE,
        "melchior.model": "custom-melchior",
        "balthasar.maxTokens": 9999,
      }),
      secretStore({
        [SECRET_KEYS.MELCHIOR]: "k1",
        [SECRET_KEYS.BALTHASAR]: "k2",
        [SECRET_KEYS.CASPER]: "k3",
      }),
    );

    expect(config.MELCHIOR.apiKey).toBe("k1");
    expect(config.MELCHIOR.model).toBe("custom-melchior"); // settings wins
    expect(config.MELCHIOR.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
    expect(config.BALTHASAR.maxTokens).toBe(9999); // settings wins
    expect(config.CASPER.model).toBe(DEFAULT_MODEL.CASPER); // default fallback
  });

  it("falls back to the env file when no secret is stored", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `magi-ext-env-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      "MELCHIOR_API_KEY=env-k1\nBALTHASAR_API_KEY=env-k2\nCASPER_API_KEY=env-k3\n",
      "utf-8",
    );
    try {
      const config = await resolveUnitConfigs(
        reader({ envFile: file }),
        secretStore({}),
      );
      expect(config.MELCHIOR.apiKey).toBe("env-k1");
      expect(config.BALTHASAR.apiKey).toBe("env-k2");
      expect(config.CASPER.apiKey).toBe("env-k3");
      // reasoning-model floor: MELCHIOR (deepseek) is raised to 128 K
      expect(config.MELCHIOR.maxTokens).toBe(131072);
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("throws one aggregated error listing missing units", async () => {
    await expect(
      resolveUnitConfigs(
        reader({ envFile: MISSING_ENV_FILE }),
        secretStore({ [SECRET_KEYS.BALTHASAR]: "k2" }),
      ),
    ).rejects.toThrowError(/APIキーが未設定: MELCHIOR, CASPER.*MAGI: APIキーを設定/s);
  });

  it("throws when no source has any key at all", async () => {
    await expect(
      resolveUnitConfigs(reader({ envFile: MISSING_ENV_FILE }), secretStore({})),
    ).rejects.toThrowError(/APIキーが未設定/);
  });

  it("hints at an unreadable envFile instead of pretending keys are missing (finding #10)", async () => {
    await expect(
      resolveUnitConfigs(reader({ envFile: MISSING_ENV_FILE }), secretStore({})),
    ).rejects.toThrowError(/envFileが読めません: Z:\/definitely\/missing\/.env.local/);
  });

  it("resolves envFile paths via resolvePath (finding #10: ${workspaceFolder}/relative)", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `magi-resolve-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      "MELCHIOR_API_KEY=resolved-k1\nBALTHASAR_API_KEY=resolved-k2\nCASPER_API_KEY=resolved-k3\n",
      "utf-8",
    );
    try {
      const config = await resolveUnitConfigs(
        reader({ envFile: "${workspaceFolder}/shared/.env.local" }),
        secretStore({}),
        { resolvePath: () => file },
      );
      expect(config.CASPER.apiKey).toBe("resolved-k3");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("resolves models from the selected named profile", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `magi-ext-profile-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      [
        "MAGI_PROFILES=flash,frontier",
        "MAGI_PROFILE=flash",
        "MELCHIOR_API_KEY=k1",
        "BALTHASAR_API_KEY=k2",
        "CASPER_API_KEY=k3",
        "MELCHIOR_MODEL=base-m",
        "BALTHASAR_MODEL=base-b",
        "CASPER_MODEL=base-c",
        "MAGI_PROFILE_FLASH_MELCHIOR_MODEL=flash-m",
        "MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=frontier-m",
        "MAGI_PROFILE_FRONTIER_BALTHASAR_MODEL=frontier-b",
        "MAGI_PROFILE_FRONTIER_CASPER_MODEL=frontier-c",
        "",
      ].join("\n"),
      "utf-8",
    );
    try {
      const config = await resolveUnitConfigs(
        reader({ envFile: file }),
        secretStore({}),
        { profile: "frontier" },
      );
      expect(config.MELCHIOR.model).toBe("frontier-m");
      expect(config.BALTHASAR.model).toBe("frontier-b");
      expect(config.CASPER.model).toBe("frontier-c");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("logs the effective key source without disturbing the user (finding #5)", async () => {
    const logs: string[] = [];
    await resolveUnitConfigs(
      reader({ envFile: MISSING_ENV_FILE }),
      secretStore({ [SECRET_KEYS.BALTHASAR]: "k2" }),
      // MELCHIOR/CASPER missing -> error, but the log for BALTHASAR was emitted
      { log: (line) => logs.push(line) },
    ).catch(() => undefined);
    expect(logs.some((l) => l.includes("BALTHASAR: key=SecretStorage"))).toBe(true);
  });

  it("treats absent SecretStorage as missing keys (no plaintext fallback)", async () => {
    await expect(
      resolveUnitConfigs(reader({ envFile: MISSING_ENV_FILE }), undefined),
    ).rejects.toThrowError(/APIキーが未設定/);
  });

  it("never sends a SecretStorage key to a custom URL it was not stored for", async () => {
    const secrets = secretStore({
      [SECRET_KEYS.MELCHIOR]: "secret-key",
      [SECRET_KEYS.BALTHASAR]: "k2",
      [SECRET_KEYS.CASPER]: "k3",
    });
    // A custom URL with only a SecretStorage key: refused (the key has no
    // recorded endpoint, so it may not travel to an unpaired host).
    await expect(
      resolveUnitConfigs(
        reader({
          envFile: MISSING_ENV_FILE,
          "melchior.baseUrl": "https://other.example.test/v1",
        }),
        secrets,
      ),
    ).rejects.toThrowError(/APIキーが未設定/);
    // The built-in endpoint is always allowed for a SecretStorage key.
    const config = await resolveUnitConfigs(reader({ envFile: MISSING_ENV_FILE }), secrets);
    expect(config.MELCHIOR.apiKey).toBe("secret-key");
  });
});

describe("resolveApiKeyForUrl (shared pairing rule)", () => {
  it("sends a settings key to the settings URL", () => {
    const result = resolveApiKeyForUrl({
      unit: "MELCHIOR",
      settingsKey: "s-key",
      settingsUrl: "https://custom.example.test/v1",
    });
    expect(result).toEqual({ apiKey: "s-key", baseUrl: "https://custom.example.test/v1" });
  });

  it("refuses a SecretStorage key for a custom URL but allows the default", () => {
    expect(
      resolveApiKeyForUrl({
        unit: "MELCHIOR",
        secretKey: "secret",
        settingsUrl: "https://custom.example.test/v1",
      }).apiKey,
    ).toBeUndefined();
    const withDefault = resolveApiKeyForUrl({ unit: "MELCHIOR", secretKey: "secret" });
    expect(withDefault.apiKey).toBe("secret");
    expect(withDefault.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
  });

  it("keeps an env key with the env URL", () => {
    expect(
      resolveApiKeyForUrl({
        unit: "CASPER",
        envKey: "env-key",
        envUrl: "https://env.example.test/v1",
      }),
    ).toEqual({ apiKey: "env-key", baseUrl: "https://env.example.test/v1" });
  });

  it("returns no key when nothing matches the URL", () => {
    const result = resolveApiKeyForUrl({
      unit: "CASPER",
      settingsUrl: "https://custom.example.test/v1",
    });
    expect(result.apiKey).toBeUndefined();
    expect(result.baseUrl).toBe("https://custom.example.test/v1");
  });

  it("treats an empty settings URL as unset (SecretStorage guard intact)", () => {
    const result = resolveApiKeyForUrl({ unit: "MELCHIOR", secretKey: "secret", settingsUrl: "  " });
    expect(result.apiKey).toBe("secret");
    expect(result.baseUrl).toBe("https://opencode.ai/inference/openai/v1");
  });
});
