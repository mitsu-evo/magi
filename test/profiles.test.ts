import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  configuredDefaultProfile,
  inspectUnitConfig,
  listProfiles,
  loadConfigSnapshot,
  loadUnitConfig,
  loadUnitConfigs,
  normalizeEndpoint,
  parseProfileList,
  redactEndpoint,
  resolveProfileName,
  summarizeProfiles,
} from "../src/core/config.js";

const MISSING = "Z:/definitely/missing/.env.local";

function withEnvFile(content: string, run: (envFile: string) => void): void {
  const file = path.join(os.tmpdir(), `magi-profile-${Math.random().toString(36).slice(2)}.env`);
  fs.writeFileSync(file, content, "utf-8");
  try {
    run(file);
  } finally {
    fs.unlinkSync(file);
  }
}

describe("named configuration profiles", () => {
  it("uses an explicit registry and resolves MAGI_PROFILE as the MCP default", () => {
    const options = {
      env: { MAGI_PROFILES: "flash,balanced,frontier", MAGI_PROFILE: "balanced" },
      envFile: MISSING,
    };
    expect(listProfiles(options)).toEqual(["flash", "balanced", "frontier"]);
    expect(resolveProfileName(undefined, options)).toBe("balanced");
    expect(resolveProfileName("flash", options)).toBe("flash");
  });

  it("keeps direct legacy calls unchanged even when MAGI_PROFILE exists", () => {
    const config = loadUnitConfig("MELCHIOR", {
      env: {
        MAGI_PROFILES: "flash",
        MAGI_PROFILE: "flash",
        MELCHIOR_API_KEY: "base-key",
        MELCHIOR_MODEL: "base-model",
        MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "flash-model",
      },
      envFile: MISSING,
    });
    expect(config.model).toBe("base-model");
    expect(config.apiKey).toBe("base-key");
  });

  it("overlays model and budgets while inheriting the existing endpoint credential", () => {
    const options = {
      profile: "frontier",
      env: {
        MAGI_PROFILES: "frontier",
        MELCHIOR_API_KEY: "shared-key",
        MELCHIOR_BASE_URL: "https://base.test/v1",
        MELCHIOR_MODEL: "base-model",
        MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL: "frontier-model",
        MAGI_PROFILE_FRONTIER_MELCHIOR_MAX_TOKENS: "32000",
      },
      envFile: MISSING,
    };
    const config = loadUnitConfig("MELCHIOR", options);
    expect(config).toMatchObject({
      apiKey: "shared-key",
      baseUrl: "https://base.test/v1",
      model: "frontier-model",
      maxTokens: 32000,
    });
  });

  it("gives profile values priority over base values, with real env winning inside each layer", () => {
    withEnvFile(
      [
        "MAGI_PROFILES=flash",
        "MELCHIOR_API_KEY=file-key",
        "MAGI_PROFILE_FLASH_MELCHIOR_MODEL=file-profile-model",
        "MAGI_PROFILE_FLASH_MELCHIOR_JSON_MODE=false",
        "",
      ].join("\n"),
      (envFile) => {
        const config = loadUnitConfig("MELCHIOR", {
          profile: "flash",
          env: {
            MELCHIOR_MODEL: "base-env-model",
            MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "env-profile-model",
          },
          envFile,
        });
        expect(config.model).toBe("env-profile-model");
        expect(config.apiKey).toBe("file-key");
        expect(config.jsonMode).toBe(false);
      },
    );
  });

  it("rejects unregistered and malformed profiles instead of falling back silently", () => {
    expect(() =>
      loadUnitConfig("MELCHIOR", {
        profile: "fronteir",
        env: {
          MAGI_PROFILES: "frontier",
          MELCHIOR_API_KEY: "key",
          MAGI_PROFILE_FRONTEIR_MELCHIOR_MODEL: "typo-model",
        },
        envFile: MISSING,
      }),
    ).toThrow(/unknown profile "fronteir"/);
    expect(() => parseProfileList("flash,bad-name")).toThrow(/invalid profile/);
    expect(() => resolveProfileName("../secret", { env: {}, envFile: MISSING })).toThrow(/invalid profile/);
  });

  it("refuses to reuse a base API key when a profile changes the endpoint", () => {
    const env = {
      MAGI_PROFILES: "frontier",
      MELCHIOR_API_KEY: "base-secret",
      MELCHIOR_BASE_URL: "https://base.test/v1",
      MAGI_PROFILE_FRONTIER_MELCHIOR_BASE_URL: "https://other.test/v1",
    };
    expect(() =>
      loadUnitConfig("MELCHIOR", { profile: "frontier", env, envFile: MISSING }),
    ).toThrow(/changes BASE_URL without a profile API_KEY/);

    const paired = loadUnitConfig("MELCHIOR", {
      profile: "frontier",
      env: { ...env, MAGI_PROFILE_FRONTIER_MELCHIOR_API_KEY: "profile-secret" },
      envFile: MISSING,
    });
    expect(paired.baseUrl).toBe("https://other.test/v1");
    expect(paired.apiKey).toBe("profile-secret");
  });

  it("allows credential inheritance for the same endpoint despite trailing slashes", () => {
    const config = loadUnitConfig("MELCHIOR", {
      profile: "flash",
      env: {
        MAGI_PROFILES: "flash",
        MELCHIOR_API_KEY: "shared-key",
        MELCHIOR_BASE_URL: "https://same.test/v1",
        MAGI_PROFILE_FLASH_MELCHIOR_BASE_URL: "https://same.test/v1/",
      },
      envFile: MISSING,
    });
    expect(config.apiKey).toBe("shared-key");
    expect(config.baseUrl).toBe("https://same.test/v1/");
  });

  it("requires an explicit endpoint when a profile provides only its own key", () => {
    const env = {
      MAGI_PROFILES: "frontier",
      MELCHIOR_API_KEY: "base-secret",
      MELCHIOR_BASE_URL: "https://base.test/v1",
      MAGI_PROFILE_FRONTIER_MELCHIOR_API_KEY: "profile-secret",
    };
    expect(() =>
      loadUnitConfig("MELCHIOR", { profile: "frontier", env, envFile: MISSING }),
    ).toThrow(/sets API_KEY without a profile BASE_URL/);

    const paired = loadUnitConfig("MELCHIOR", {
      profile: "frontier",
      env: { ...env, MAGI_PROFILE_FRONTIER_MELCHIOR_BASE_URL: "https://base.test/v1/" },
      envFile: MISSING,
    });
    expect(paired.apiKey).toBe("profile-secret");
  });

  it("normalises profile names and endpoint identity", () => {
    const config = loadUnitConfig("MELCHIOR", {
      profile: " FLASH ",
      env: {
        MAGI_PROFILES: " Flash ",
        MELCHIOR_API_KEY: "key",
        MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "flash-model",
      },
      envFile: MISSING,
    });
    expect(config.model).toBe("flash-model");
    expect(configuredDefaultProfile({
      env: { MAGI_PROFILE: " FLASH " },
      envFile: MISSING,
    })).toBe("flash");
    expect(normalizeEndpoint("HTTPS://Same.Test:443/v1/")).toBe("https://same.test/v1");
  });

  it("loads configs and provenance from one selected snapshot", () => {
    const env = {
      MAGI_PROFILES: "flash",
      MELCHIOR_API_KEY: "file-key",
      BALTHASAR_API_KEY: "file-key",
      CASPER_API_KEY: "file-key",
      MELCHIOR_MODEL: "base-model",
      MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "flash-model",
    };
    const snapshot = loadConfigSnapshot({ profile: "flash", env, envFile: MISSING }, false);
    expect(snapshot.profile).toBe("flash");
    expect(snapshot.configs.MELCHIOR.model).toBe("flash-model");
    expect(snapshot.origins.MELCHIOR.model).toBe("profile_env");
    expect(snapshot.origins.MELCHIOR.apiKey).toBe("base_env");
    expect(inspectUnitConfig("MELCHIOR", { profile: "flash", env, envFile: MISSING }).origins.model).toBe(
      "profile_env",
    );
  });

  it("summarises profiles without exposing keys or endpoint URLs", () => {
    const summaries = summarizeProfiles({
      env: {
        MAGI_PROFILES: "flash,frontier",
        MELCHIOR_API_KEY: "secret-value",
        MELCHIOR_BASE_URL: "https://private.example/v1",
        MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "flash-model",
        MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL: "frontier-model",
      },
      envFile: MISSING,
    });
    expect(summaries[0]).toMatchObject({
      name: "flash",
      units: { MELCHIOR: { model: "flash-model" } },
    });
    const serialized = JSON.stringify(summaries);
    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("private.example");
  });

  it("reports an invalid profile registry instead of throwing the whole summary", () => {
    const summaries = summarizeProfiles({
      env: { MAGI_PROFILES: "flash,BAD NAME" },
      envFile: MISSING,
    });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]!.name).toBe("<invalid MAGI_PROFILES>");
    expect(summaries[0]!.error).toContain("invalid profile");
  });

  it("treats empty profile fields as unset and falls back to base values", () => {
    const config = loadUnitConfig("MELCHIOR", {
      profile: "flash",
      env: {
        MAGI_PROFILES: "flash",
        MELCHIOR_API_KEY: "base-key",
        MELCHIOR_MODEL: "base-model",
        MAGI_PROFILE_FLASH_MELCHIOR_API_KEY: "",
        MAGI_PROFILE_FLASH_MELCHIOR_MODEL: "",
      },
      envFile: MISSING,
    });
    expect(config.apiKey).toBe("base-key");
    expect(config.model).toBe("base-model");
  });

  it("redacts userinfo and query values from displayed endpoints", () => {
    expect(redactEndpoint("https://user:pass@private.example/v1?token=secret")).toBe(
      "https://***@private.example/v1?<redacted>",
    );
  });

  it("loads all three units from the selected profile", () => {
    const configs = loadUnitConfigs({
      profile: "balanced",
      env: {
        MAGI_PROFILES: "balanced",
        MELCHIOR_API_KEY: "m-key",
        BALTHASAR_API_KEY: "b-key",
        CASPER_API_KEY: "c-key",
        MAGI_PROFILE_BALANCED_MELCHIOR_MODEL: "m-balanced",
        MAGI_PROFILE_BALANCED_BALTHASAR_MODEL: "b-balanced",
        MAGI_PROFILE_BALANCED_CASPER_MODEL: "c-balanced",
      },
      envFile: MISSING,
    });
    expect(configs.MELCHIOR.model).toBe("m-balanced");
    expect(configs.BALTHASAR.model).toBe("b-balanced");
    expect(configs.CASPER.model).toBe("c-balanced");
  });
});
