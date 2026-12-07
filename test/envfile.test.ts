import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnvFileInto } from "../src/core/envfile.js";

function parse(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  const file = path.join(os.tmpdir(), `magi-env-test-${Math.random().toString(36).slice(2)}.env`);
  fs.writeFileSync(file, content, "utf-8");
  loadEnvFileInto(env, file);
  fs.unlinkSync(file);
  return env;
}

describe("loadEnvFileInto (parity with server.py _load_env_file)", () => {
  it("parses KEY=VALUE lines", () => {
    expect(parse("A=1\nB = two\n")).toEqual({ A: "1", B: "two" });
  });

  it("skips blanks, comments and lines without '='", () => {
    expect(parse("\n# comment\nNOEQUALS\nA=1\n")).toEqual({ A: "1" });
  });

  it("strips surrounding quotes (double then single)", () => {
    expect(parse('A="x"\nB=\'y\'\nC="z\'')).toEqual({ A: "x", B: "y", C: "z" });
  });

  it("skips placeholder values containing '<'", () => {
    expect(parse("A=<your-key>\nB=ok\n")).toEqual({ B: "ok" });
    expect(parse("A<B=1\nC=2\n")).toEqual({ C: "2" });
  });

  it("first value wins (setdefault semantics)", () => {
    expect(parse("A=1\nA=2\n")).toEqual({ A: "1" });
  });

  it("handles CRLF and BOM", () => {
    expect(parse("\uFEFFA=1\r\nB=2\r\n")).toEqual({ A: "1", B: "2" });
  });

  it("ignores a missing file", () => {
    const env: Record<string, string> = { KEEP: "1" };
    loadEnvFileInto(env, "Z:/definitely/missing/.env.local");
    expect(env).toEqual({ KEEP: "1" });
  });
});
