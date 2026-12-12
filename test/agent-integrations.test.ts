import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.join(process.cwd(), "scripts", "install-agent-integrations.mjs");
const dirs: string[] = [];

function makeFixture(): {
  root: string;
  home: string;
  server: string;
  commands: string;
  skill: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "magi-agent-setup-"));
  dirs.push(root);
  const home = path.join(root, "home");
  const server = path.join(root, "dist", "mcp", "server.js");
  const commands = path.join(root, "commands", "magi");
  const skill = path.join(root, "skill", "magi");
  fs.mkdirSync(path.dirname(server), { recursive: true });
  fs.writeFileSync(server, "", "utf-8");
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts", "restart-http.mjs"), "// restart\n", "utf-8");
  fs.mkdirSync(commands, { recursive: true });
  fs.writeFileSync(path.join(commands, "consult.md"), "consult $ARGUMENTS\n", "utf-8");
  fs.writeFileSync(path.join(commands, "restart.md"), "restart\n", "utf-8");
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, "SKILL.md"), "# MAGI\n", "utf-8");
  fs.mkdirSync(home, { recursive: true });
  return { root, home, server, commands, skill };
}

function install(
  fixture: ReturnType<typeof makeFixture>,
  extra: string[] = [],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(
    process.execPath,
    [
      SCRIPT,
      "--home",
      fixture.home,
      "--server",
      fixture.server,
      "--commands",
      fixture.commands,
      "--skill",
      fixture.skill,
      "--claude",
      "--codex",
      ...extra,
    ],
    { encoding: "utf-8" },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("install-agent-integrations", () => {
  it("installs Claude Code MCP, flat commands and skill", () => {
    const fixture = makeFixture();
    expect(install(fixture).status).toBe(0);

    const config = JSON.parse(fs.readFileSync(path.join(fixture.home, ".claude.json"), "utf-8"));
    expect(config.mcpServers.magi).toEqual({
      type: "stdio",
      command: "node",
      args: [fixture.server, "--transport", "stdio"],
    });
    expect(fs.existsSync(path.join(fixture.home, ".claude", "commands", "magi-consult.md"))).toBe(true);
    const restart = fs.readFileSync(
      path.join(fixture.home, ".claude", "commands", "magi-restart.md"),
      "utf-8",
    );
    expect(restart).toContain(path.join(fixture.root, "scripts", "restart-http.mjs"));
    expect(fs.readFileSync(path.join(fixture.home, ".claude", "skills", "magi", "SKILL.md"), "utf-8"))
      .toBe("# MAGI\n");
  });

  it("installs Codex MCP, prompts and both skill scopes without duplicates", () => {
    const fixture = makeFixture();
    expect(install(fixture).status).toBe(0);
    expect(install(fixture).status).toBe(0);

    const configPath = path.join(fixture.home, ".codex", "config.toml");
    const toml = fs.readFileSync(configPath, "utf-8");
    expect(toml.match(/^\[mcp_servers\.magi\]$/gm)).toHaveLength(1);
    expect(toml).toContain("tool_timeout_sec = 300");
    expect(toml.replace(/\\\\/g, "\\")).toContain(fixture.server);
    expect(fs.readFileSync(path.join(fixture.home, ".codex", "prompts", "magi-restart.md"), "utf-8"))
      .toContain("restart-http.mjs");
    expect(fs.existsSync(path.join(fixture.home, ".codex", "skills", "magi", "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(fixture.home, ".agents", "skills", "magi", "SKILL.md"))).toBe(true);
  });

  it("detects stale Codex MCP entries and only replaces them with force", () => {
    const fixture = makeFixture();
    const configPath = path.join(fixture.home, ".codex", "config.toml");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      "[mcp_servers.magi] # existing\ncommand = 'old-node'\nargs = ['old.js']\n",
      "utf-8",
    );
    const stale = install(fixture);
    expect(stale.status).toBe(2);
    expect(stale.stderr).toContain("force-agent-mcp");
    expect(fs.readFileSync(configPath, "utf-8")).toContain("old-node");

    const forced = install(fixture, ["--force-agent-mcp"]);
    expect(forced.status).toBe(0); // force rewrite succeeds; comment loss is informational
    const updated = fs.readFileSync(configPath, "utf-8").replace(/\\\\/g, "\\");
    expect(updated).toContain(fixture.server);
    expect(updated).not.toContain("old-node");
  });

  it("generates an absolute-path OpenCode restart command", () => {
    const fixture = makeFixture();
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--home",
        fixture.home,
        "--server",
        fixture.server,
        "--commands",
        fixture.commands,
        "--skill",
        fixture.skill,
        "--opencode",
      ],
      { encoding: "utf-8" },
    );
    expect(result.status).toBe(0);
    const restart = fs.readFileSync(
      path.join(fixture.home, ".config", "opencode", "commands", "magi", "restart.md"),
      "utf-8",
    );
    expect(restart).toContain(path.join(fixture.root, "scripts", "restart-http.mjs"));
    expect(fs.existsSync(
      path.join(fixture.home, ".config", "opencode", "commands", "magi", "consult.md"),
    )).toBe(true);
  });

  it("rejects omitted source arguments instead of copying the current directory", () => {
    const fixture = makeFixture();
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--home", fixture.home, "--server", fixture.server, "--claude"],
      { encoding: "utf-8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--server, --commands and --skill are required");
  });

  it("still installs commands and skills when Claude's config is invalid", () => {
    const fixture = makeFixture();
    fs.writeFileSync(path.join(fixture.home, ".claude.json"), "{ broken", "utf-8");
    const result = install(fixture);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Claude Code MCP config not updated");
    expect(fs.existsSync(path.join(fixture.home, ".claude", "commands", "magi-consult.md"))).toBe(true);
  });
});
