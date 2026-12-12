import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = path.join(process.cwd(), "scripts", "restart-http.mjs");

describe("restart-http safety", () => {
  it("refuses --allow-config-write on a non-loopback host", () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--dry-run", "--host", "0.0.0.0", "--allow-config-write"],
      { encoding: "utf-8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("loopback host");
  });

  it("rejects loopback-looking DNS names for config writes", () => {
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--dry-run", "--host", "127.0.0.1.example.com", "--allow-config-write"],
      { encoding: "utf-8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("loopback host");
  });

  it("rejects invalid ports before touching the system", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--port", "0"], {
      encoding: "utf-8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("invalid port");
  });
});
