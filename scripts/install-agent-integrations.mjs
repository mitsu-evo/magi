/**
 * Install MAGI integration for Claude Code and Codex CLI.
 *
 * Shared by magi-setup.ps1 and install.sh so JSON/TOML merging, backups and
 * command/skill placement are identical on every platform.
 *
 * Usage:
 *   node scripts/install-agent-integrations.mjs
 *        --server <dist/mcp/server.js> --commands <commands/magi>
 *        --skill <skill/magi> [--claude] [--codex]
 *        [--home <dir>] [--stamp yyyyMMdd-HHmmss] [--force-agent-mcp]
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

function argValue(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const home = path.resolve(argValue("home", os.homedir()));
const serverArg = argValue("server", "");
const commandsArg = argValue("commands", "");
const skillArg = argValue("skill", "");
if (!serverArg || !commandsArg || !skillArg) {
  throw new Error("--server, --commands and --skill are required");
}
const serverPath = path.resolve(serverArg);
const commandsSrc = path.resolve(commandsArg);
const skillSrc = path.resolve(skillArg);
const stamp = argValue("stamp", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
const installClaude = process.argv.includes("--claude");
const installCodex = process.argv.includes("--codex");
const installOpencode = process.argv.includes("--opencode");
const forceAgentMcp = process.argv.includes("--force-agent-mcp");
const repoRoot = path.resolve(path.dirname(serverPath), "..", "..");
const restartScript = path.join(repoRoot, "scripts", "restart-http.mjs");

for (const [label, target] of [
  ["server", serverPath],
  ["commands", commandsSrc],
  ["skill", skillSrc],
]) {
  if (!fs.existsSync(target)) throw new Error(`${label} source not found: ${target}`);
}
for (const [label, target] of [
  ["commands", commandsSrc],
  ["skill", skillSrc],
]) {
  if (!fs.statSync(target).isDirectory()) throw new Error(`${label} source is not a directory: ${target}`);
  if (path.resolve(target) === process.cwd() || path.resolve(target) === repoRoot) {
    throw new Error(`${label} source points at the repository root, refusing to install: ${target}`);
  }
}
if (!fs.existsSync(restartScript)) {
  throw new Error(`restart helper not found: ${restartScript}`);
}

function sortObject(value) {
  if (Array.isArray(value)) return value.map(sortObject);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortObject(value[key])]),
  );
}

function sameJson(left, right) {
  return JSON.stringify(sortObject(left)) === JSON.stringify(sortObject(right));
}

const warnings = [];
function warn(message) {
  warnings.push(message);
  console.error(`[warn] ${message}`);
}

function uniqueBackupPath(backupRoot, name) {
  let candidate = path.join(backupRoot, `${name}.${stamp}`);
  for (let index = 1; fs.existsSync(candidate); index++) {
    candidate = path.join(backupRoot, `${name}.${stamp}-${index}`);
  }
  return candidate;
}

function backupFile(source, backupRoot) {
  if (!fs.existsSync(source)) return undefined;
  fs.mkdirSync(backupRoot, { recursive: true });
  const destination = uniqueBackupPath(backupRoot, path.basename(source));
  fs.copyFileSync(source, destination);
  return destination;
}

function retireDirectory(destination, backupRoot) {
  if (!fs.existsSync(destination)) return undefined;
  fs.mkdirSync(backupRoot, { recursive: true });
  const backup = uniqueBackupPath(backupRoot, path.basename(destination));
  fs.renameSync(destination, backup);
  return backup;
}

function copyDirWithBackup(source, destination, backupRoot) {
  const temp = `${destination}.magi-new-${process.pid}`;
  fs.rmSync(temp, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, temp, { recursive: true, force: true });
  const backup = retireDirectory(destination, backupRoot);
  try {
    fs.renameSync(temp, destination);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    if (backup && !fs.existsSync(destination)) {
      fs.renameSync(backup, destination);
    }
    throw error;
  }
  return backup;
}

function writeJsonAtomic(target, value, stat) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf-8");
  if (stat) {
    try {
      fs.chmodSync(temp, stat.mode & 0o7777);
    } catch {
      // Best effort on platforms where chmod is restricted.
    }
  }
  fs.renameSync(temp, target);
}

function writeTextAtomic(target, text, stat) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, text, "utf-8");
  if (stat) {
    try {
      fs.chmodSync(temp, stat.mode & 0o7777);
    } catch {
      // Best effort.
    }
  }
  fs.renameSync(temp, target);
}

function restartCommand(agentName) {
  return [
    "---",
    "description: MAGI MCP HTTPサーバーを再起動（PID照合・healthz確認）",
    "argument-hint: [--port 8765] [--host 127.0.0.1]",
    "---",
    "",
    `MAGIのMCP HTTPサーバーを再起動します（${agentName}）。`,
    "",
    "次のコマンドを実行してください:",
    "",
    "```powershell",
    `node "${restartScript}" $ARGUMENTS`,
    "```",
    "",
    "通常の再起動では `--allow-config-write` を付けないでください。設定変更は",
    "`scripts/config-write.mjs`（一時サーバー方式）を使います。",
    "",
    "結果の旧PID・新PID・URL・healthz・ログパスを表で報告してください。",
    "ポート上のプロセスがMAGIの `dist/mcp/server.js` と確認できない場合、スクリプトは停止せず失敗します。",
    "Windows以外では `node \"<script>\" ...` をそのまま実行してください。",
    "",
  ].join("\n");
}

function installCommandFiles(destinationDir, backupRoot, prefix, agentName) {
  fs.mkdirSync(destinationDir, { recursive: true });
  const installed = [];
  const backups = [];
  for (const entry of fs.readdirSync(commandsSrc, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const name = entry.name.slice(0, -3);
    const destination = path.join(destinationDir, `${prefix}${name}.md`);
    const backup = backupFile(destination, backupRoot);
    if (backup) backups.push(backup);
    const text =
      name === "restart"
        ? restartCommand(agentName)
        : fs.readFileSync(path.join(commandsSrc, entry.name), "utf-8");
    const stat = fs.existsSync(destination) ? fs.statSync(destination) : undefined;
    writeTextAtomic(destination, text, stat);
    installed.push(destination);
  }
  return { installed, backups };
}

function claudeIntegration() {
  const configPath = path.join(home, ".claude.json");
  const backupRoot = path.join(home, ".claude", "magi-setup-backups");
  fs.mkdirSync(path.dirname(backupRoot), { recursive: true });
  let configResult = {
    config: configPath,
    configChanged: false,
    stale: false,
    error: undefined,
  };
  try {
    let config = {};
    let stat;
    if (fs.existsSync(configPath)) {
      stat = fs.statSync(configPath);
      const text = fs.readFileSync(configPath, "utf-8").replace(/^\uFEFF/, "");
      config = text.trim() ? JSON.parse(text) : {};
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error("top-level config must be a JSON object");
    }
    if (
      config.mcpServers !== undefined &&
      (!config.mcpServers || typeof config.mcpServers !== "object" || Array.isArray(config.mcpServers))
    ) {
      throw new Error("mcpServers must be a JSON object");
    }
    const servers = config.mcpServers ?? {};
    const expected = {
      type: "stdio",
      command: "node",
      args: [serverPath, "--transport", "stdio"],
    };
    const existing = servers.magi;
    if (existing) {
      if (!sameJson(existing, expected)) {
        configResult.stale = true;
        if (!forceAgentMcp) {
          warn(
            `Claude Code mcpServers.magi already exists with different settings; ` +
              `use --force-agent-mcp to replace it (${configPath})`,
          );
        } else {
          servers.magi = expected;
          config.mcpServers = servers;
          backupFile(configPath, backupRoot);
          writeJsonAtomic(configPath, config, stat);
          configResult.configChanged = true;
        }
      }
    } else {
      servers.magi = expected;
      config.mcpServers = servers;
      backupFile(configPath, backupRoot);
      writeJsonAtomic(configPath, config, stat);
      configResult.configChanged = true;
    }
  } catch (error) {
    configResult.error = error instanceof Error ? error.message : String(error);
    warn(`Claude Code MCP config not updated: ${configResult.error}`);
  }

  // Flat filenames create /magi-consult, /magi-restart just like OpenCode.
  const commandResult = installCommandFiles(
    path.join(home, ".claude", "commands"),
    backupRoot,
    "magi-",
    "Claude Code",
  );
  const oldNamespaced = path.join(home, ".claude", "commands", "magi");
  const retired = retireDirectory(oldNamespaced, backupRoot);
  const skillDest = path.join(home, ".claude", "skills", "magi");
  const skillBackup = copyDirWithBackup(skillSrc, skillDest, backupRoot);
  return {
    agent: "claude-code",
    ...configResult,
    commands: commandResult.installed,
    skills: [skillDest],
    backups: [
      ...(retired ? [retired] : []),
      ...commandResult.backups,
      ...(skillBackup ? [skillBackup] : []),
    ],
  };
}

function codexIntegration() {
  const codexHome = path.join(home, ".codex");
  const configPath = path.join(codexHome, "config.toml");
  const backupRoot = path.join(codexHome, "magi-setup-backups");
  fs.mkdirSync(codexHome, { recursive: true });
  let configResult = {
    config: configPath,
    configChanged: false,
    stale: false,
    error: undefined,
  };
  try {
    const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf-8") : "";
    const stat = fs.existsSync(configPath) ? fs.statSync(configPath) : undefined;
    const parsed = existing.trim() ? parseToml(existing) : {};
    const mcpServers = parsed.mcp_servers ?? {};
    const expected = {
      command: "node",
      args: [serverPath, "--transport", "stdio"],
      startup_timeout_sec: 30,
      tool_timeout_sec: 300,
    };
    const current = mcpServers.magi;
    if (current) {
      if (!sameJson(current, expected)) {
        configResult.stale = true;
        if (!forceAgentMcp) {
          warn(
            `Codex mcp_servers.magi already exists with different settings; ` +
              `use --force-agent-mcp to replace it (${configPath})`,
          );
        } else {
          console.error("[info] --force-agent-mcp rewrites Codex config.toml; TOML comments may be removed");
          mcpServers.magi = expected;
          parsed.mcp_servers = mcpServers;
          backupFile(configPath, backupRoot);
          writeTextAtomic(configPath, stringifyToml(parsed), stat);
          configResult.configChanged = true;
        }
      }
    } else {
      const block = [
        "",
        "[mcp_servers.magi]",
        "command = 'node'",
        `args = [${tomlLiteral(serverPath)}, '--transport', 'stdio']`,
        "startup_timeout_sec = 30",
        "tool_timeout_sec = 300",
        "",
      ].join("\n");
      const next = existing + (existing && !existing.endsWith("\n") ? "\n" : "") + block;
      parseToml(next); // validate before touching the real file
      backupFile(configPath, backupRoot);
      writeTextAtomic(configPath, next, stat);
      configResult.configChanged = true;
    }
  } catch (error) {
    configResult.error = error instanceof Error ? error.message : String(error);
    warn(`Codex MCP config not updated: ${configResult.error}`);
  }

  const promptResult = installCommandFiles(
    path.join(codexHome, "prompts"),
    backupRoot,
    "magi-",
    "Codex CLI",
  );
  const skillDestinations = [
    path.join(codexHome, "skills", "magi"),
    path.join(home, ".agents", "skills", "magi"),
  ];
  const skillBackups = skillDestinations
    .map((destination) => copyDirWithBackup(skillSrc, destination, backupRoot))
    .filter(Boolean);
  return {
    agent: "codex",
    ...configResult,
    prompts: promptResult.installed,
    skills: skillDestinations,
    backups: [...promptResult.backups, ...skillBackups],
  };
}

function tomlLiteral(value) {
  // JSON string escaping is also valid for TOML basic strings and, unlike a
  // TOML literal string, handles a path containing a single quote.
  return JSON.stringify(value);
}

function opencodeIntegration() {
  const backupRoot = path.join(home, ".config", "opencode", "magi-setup-backups");
  const result = installCommandFiles(
    path.join(home, ".config", "opencode", "commands", "magi"),
    backupRoot,
    "",
    "OpenCode",
  );
  return {
    agent: "opencode-commands",
    commands: result.installed,
    backups: result.backups,
  };
}

const results = [];
if (installOpencode) results.push(opencodeIntegration());
if (installClaude) results.push(claudeIntegration());
if (installCodex) results.push(codexIntegration());
if (results.length === 0) throw new Error("select at least one of --opencode, --claude or --codex");
console.log(JSON.stringify({ home, results, warnings }, null, 2));
if (warnings.length > 0) process.exitCode = 2;
