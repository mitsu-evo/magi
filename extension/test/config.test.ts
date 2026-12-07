import { describe, expect, it } from "vitest";
import { resolveUnitConfigs, SECRET_KEYS } from "../src/config.js";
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
      // reasoning-model minimum clamp: MELCHIOR (deepseek) needs >= 12000
      expect(config.MELCHIOR.maxTokens).toBe(12000);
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
});
