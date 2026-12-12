#!/usr/bin/env bash
# MAGI installer for macOS / Linux / WSL (and Git Bash on Windows).
#
# Installs only what MAGI needs:
#   1. prerequisites (Node.js 20+, npm; git only when cloning)
#   2. npm install + npm run build
#   3. .env.local from .env.local.example when missing (chmod 600)
#   4. OpenCode integration: mcp.servers.magi, commands/magi, skills/magi
#   5. VS Code extension from magi.vsix next to this script (when code CLI exists)
#
# It does NOT install secrets or extra MCP servers (headroom/blender/etc.).
#
# Usage:
#   ./install.sh                      # run inside a checkout
#   ./install.sh --with-extension     # also install VS Code extension deps (dev)
#   ./install.sh --test               # also run the offline test suites
#   ./install.sh --check              # dry run: print what would happen
#   ./install.sh --dir ~/magi         # clone into this directory first
#   ./install.sh --no-opencode        # skip OpenCode config/commands/skill
#   ./install.sh --skip-extension     # skip magi.vsix installation
set -eu

REPO_URL="${MAGI_REPO_URL:-https://github.com/mitsu-evo/magi.git}"
TARGET_DIR=""
WITH_EXTENSION=0
WITH_OPENCODE=1
WITH_CLAUDE=1
WITH_CODEX=1
FORCE_CLAUDE=0
FORCE_CODEX=0
FORCE_AGENT_MCP=0
SKIP_VSIX=0
FORCE_MCP=0
CHECK_ONLY=0
RUN_TESTS=0
ALLOW_CLONE=1

usage() {
    cat <<'EOF'
Usage: ./install.sh [options]

  --dir <path>        clone into <path> (default: $HOME/.local/share/magi)
  --with-extension    also npm install the VS Code extension deps (dev)
  --test              run offline tests (npm test, npm run mcp:smoke)
  --check, --dry-run  print actions without changing anything
  --no-clone          never clone; require an existing checkout
  --no-opencode       skip OpenCode config / commands / skill
  --no-claude         skip Claude Code config / commands / skill
  --no-codex          skip Codex CLI config / prompts / skill
  --with-claude       configure Claude Code even when not detected
  --with-codex        configure Codex CLI even when not detected
  --force-agent-mcp   replace stale Claude/Codex MCP entries
  --skip-extension    skip installing magi.vsix
  --force-mcp         overwrite an existing mcp.servers.magi entry
  -h, --help          show this help
EOF
}

log() { printf '[%s] %s\n' "${1:-info}" "${2:-}"; }
die() { printf '[error] %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
    case "$1" in
        --dir)
            [ $# -ge 2 ] || die "--dir requires a path"
            TARGET_DIR="$2"; shift 2 ;;
        --with-extension) WITH_EXTENSION=1; shift ;;
        --no-opencode) WITH_OPENCODE=0; shift ;;
        --no-claude) WITH_CLAUDE=0; shift ;;
        --no-codex) WITH_CODEX=0; shift ;;
        --with-claude) FORCE_CLAUDE=1; shift ;;
        --with-codex) FORCE_CODEX=1; shift ;;
        --force-agent-mcp) FORCE_AGENT_MCP=1; shift ;;
        --skip-extension) SKIP_VSIX=1; shift ;;
        --force-mcp) FORCE_MCP=1; shift ;;
        --test) RUN_TESTS=1; shift ;;
        --check|--dry-run) CHECK_ONLY=1; shift ;;
        --no-clone) ALLOW_CLONE=0; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage; die "unknown option: $1" ;;
    esac
done

if [ "$WITH_CLAUDE" -eq 0 ] && [ "$FORCE_CLAUDE" -eq 1 ]; then
    die "--no-claude and --with-claude cannot be used together"
fi
if [ "$WITH_CODEX" -eq 0 ] && [ "$FORCE_CODEX" -eq 1 ]; then
    die "--no-codex and --with-codex cannot be used together"
fi

if [ -n "${BASH_SOURCE:-}" ] && [ -n "${BASH_SOURCE[0]:-}" ]; then
    SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
else
    SCRIPT_DIR=$(pwd)
fi

is_magi_repo() {
    [ -f "$1/package.json" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"magi"' "$1/package.json"
}

ROOT=""
if is_magi_repo "$SCRIPT_DIR"; then
    ROOT="$SCRIPT_DIR"
elif is_magi_repo "$SCRIPT_DIR/.."; then
    ROOT=$(cd "$SCRIPT_DIR/.." && pwd)
elif [ -n "$TARGET_DIR" ]; then
    ROOT="$TARGET_DIR"
else
    ROOT="$HOME/.local/share/magi"
fi

command -v node >/dev/null 2>&1 || die "Node.js 20+ is required (node not found)"
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 20+ is required (found: $(node --version 2>/dev/null || echo unknown))"
command -v npm >/dev/null 2>&1 || die "npm is required"

log info "MAGI root: $ROOT"

if [ ! -f "$ROOT/package.json" ]; then
    [ "$ALLOW_CLONE" -eq 1 ] || die "no checkout at $ROOT (run inside the repo, or pass --dir)"
    command -v git >/dev/null 2>&1 || die "git is required to clone MAGI"
    if [ "$CHECK_ONLY" -eq 1 ]; then
        log ok "dry run: would clone $REPO_URL -> $ROOT"
        exit 0
    fi
    log info "cloning $REPO_URL -> $ROOT"
    mkdir -p "$(dirname "$ROOT")"
    git clone --depth 1 "$REPO_URL" "$ROOT"
fi

cd "$ROOT"

# Windows (Git Bash) needs a native path inside configs and for python.
ROOT_FS="$ROOT"
if command -v cygpath >/dev/null 2>&1; then
    ROOT_FS=$(cygpath -w "$ROOT" 2>/dev/null || printf '%s' "$ROOT")
fi
# JSON string escaping for paths embedded in config snippets.
ESC_ROOT=$(printf '%s' "$ROOT_FS" | sed 's/\\/\\\\/g')

PY=""
if command -v python3 >/dev/null 2>&1; then
    PY=python3
elif command -v python >/dev/null 2>&1; then
    PY=python
fi

CLAUDE_CLI=0
command -v claude >/dev/null 2>&1 && CLAUDE_CLI=1
CODEX_CLI=0
command -v codex >/dev/null 2>&1 && CODEX_CLI=1
CLAUDE_DETECTED=0
if [ "$WITH_CLAUDE" -eq 1 ] && { [ "$FORCE_CLAUDE" -eq 1 ] || [ "$CLAUDE_CLI" -eq 1 ] || [ -d "$HOME/.claude" ]; }; then
    CLAUDE_DETECTED=1
fi
CODEX_DETECTED=0
if [ "$WITH_CODEX" -eq 1 ] && { [ "$FORCE_CODEX" -eq 1 ] || [ "$CODEX_CLI" -eq 1 ] || [ -d "$HOME/.codex" ]; }; then
    CODEX_DETECTED=1
fi

VSIX=""
for candidate in "$SCRIPT_DIR"/*.vsix; do
    if [ -f "$candidate" ]; then VSIX="$candidate"; break; fi
done

if [ "$CHECK_ONLY" -eq 1 ]; then
    log ok "dry run: node $(node --version), npm $(npm --version)"
    if [ -f .env.local ]; then
        log skip ".env.local exists"
    else
        log info "would create .env.local from .env.local.example (chmod 600)"
    fi
    log info "would run: npm install"
    if [ "$WITH_EXTENSION" -eq 1 ]; then
        log info "would run: npm install --prefix extension"
    fi
    log info "would run: npm run build"
    if [ "$RUN_TESTS" -eq 1 ]; then
        log info "would run: npm test && npm run mcp:smoke"
    fi
    if [ "$WITH_OPENCODE" -eq 1 ]; then
        log info "would register mcp.servers.magi and install /magi-* commands (including /magi-restart) plus skills to ~/.config/opencode"
    fi
    if [ "$CLAUDE_DETECTED" -eq 1 ]; then
        log info "would configure Claude Code MCP, commands and skill"
    fi
    if [ "$CODEX_DETECTED" -eq 1 ]; then
        log info "would configure Codex CLI MCP, prompts and skill"
    fi
    if [ "$SKIP_VSIX" -eq 0 ] && [ -n "$VSIX" ]; then
        log info "would install VS Code extension: $(basename "$VSIX") (when code CLI exists)"
    fi
    exit 0
fi

log info "installing dependencies (npm install)"
npm install --no-audit --no-fund

if [ "$WITH_EXTENSION" -eq 1 ]; then
    log info "installing VS Code extension dependencies"
    npm install --no-audit --no-fund --prefix extension
fi

log info "building (npm run build)"
npm run build
[ -f dist/mcp/server.js ] || die "build did not produce dist/mcp/server.js"

if [ ! -f .env.local ]; then
    cp .env.local.example .env.local
    chmod 600 .env.local 2>/dev/null || true
    log warn ".env.local created from the template - fill in the API keys (never commit it)"
else
    log skip ".env.local already exists (left unchanged)"
fi

if [ "$RUN_TESTS" -eq 1 ]; then
    log info "running offline tests"
    npm test
    npm run mcp:smoke
fi

# --- OpenCode integration ---------------------------------------------------
if [ "$WITH_OPENCODE" -eq 1 ]; then
    OC_DIR="$HOME/.config/opencode"
    OC_CONFIG="$OC_DIR/opencode.jsonc"
    OC_BACKUP="$OC_DIR/magi-setup-backups"
    mkdir -p "$OC_DIR"
    STAMP=$(date +%Y%m%d-%H%M%S)
    SERVER_JSON=$(printf '{"type":"local","command":["node","%s","--transport","stdio"]}' "$ESC_ROOT/dist/mcp/server.js")

    if [ ! -f "$OC_CONFIG" ]; then
        printf '{\n  "mcp": {\n    "servers": {\n      "magi": %s\n    }\n  }\n}\n' "$SERVER_JSON" > "$OC_CONFIG"
        log ok "created $OC_CONFIG with mcp.servers.magi"
    elif [ -n "$PY" ]; then
        rc=0
        if "$PY" - "$OC_CONFIG" "$SERVER_JSON" "$FORCE_MCP" <<'PY'
import json, os, sys
cfg_path, server_json, force = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
try:
    with open(cfg_path, encoding="utf-8-sig") as f:
        cfg = json.load(f)
except Exception:
    sys.exit(2)  # comments or invalid JSON -> snippet fallback
server = json.loads(server_json)
mcp = cfg.setdefault("mcp", {})
servers = mcp.setdefault("servers", {})
if "magi" in servers and not force:
    print("exists")
    sys.exit(3)
servers["magi"] = server
tmp = cfg_path + ".tmp"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(cfg, f, ensure_ascii=False, indent=2)
os.replace(tmp, cfg_path)
print("merged")
PY
        then
            rc=0
        else
            rc=$?
        fi

        case "$rc" in
            0)
                log ok "registered mcp.servers.magi in $OC_CONFIG"
                ;;
            3)
                log skip "mcp.servers.magi already exists (use --force-mcp to replace)"
                ;;
            *)
                mkdir -p "$OC_BACKUP"
                cp "$OC_CONFIG" "$OC_BACKUP/opencode.jsonc.$STAMP"
                printf '{\n  "mcp": {\n    "servers": {\n      "magi": %s\n    }\n  }\n}\n' "$SERVER_JSON" > "$OC_DIR/opencode.magi-snippet.jsonc"
                log warn "config not modified (comments/invalid JSON). merge snippet manually: $OC_DIR/opencode.magi-snippet.jsonc"
                ;;
        esac
    else
        mkdir -p "$OC_BACKUP"
        cp "$OC_CONFIG" "$OC_BACKUP/opencode.jsonc.$STAMP"
        printf '{\n  "mcp": {\n    "servers": {\n      "magi": %s\n    }\n  }\n}\n' "$SERVER_JSON" > "$OC_DIR/opencode.magi-snippet.jsonc"
        log warn "no python/python3 found; config not modified. merge snippet manually: $OC_DIR/opencode.magi-snippet.jsonc"
    fi

    copy_with_backup() {
        src="$1"; dest="$2"; label="$3"
        if [ -d "$dest" ] || [ -f "$dest" ]; then
            mkdir -p "$OC_BACKUP"
            mv "$dest" "$OC_BACKUP/$(basename "$dest").$STAMP"
        fi
        mkdir -p "$(dirname "$dest")"
        cp -R "$src" "$dest"
        log ok "installed $label"
    }

    MAGI_COMMANDS="consult plan review veto config doctor transport restart"
    if [ -d integrations/opencode/commands/magi ]; then
        for command in $MAGI_COMMANDS; do
            if [ ! -f "integrations/opencode/commands/magi/$command.md" ]; then
                log warn "missing slash command source: $command.md (re-clone/update MAGI)"
            fi
        done
        set -- $MAGI_COMMANDS
        command_count=$#
        copy_with_backup integrations/opencode/commands/magi "$OC_DIR/commands/magi" "commands/magi ($command_count slash commands incl. /magi-restart)"
        set --
    else
        log warn "commands/magi source not found: integrations/opencode/commands/magi"
    fi
    if [ -d skill/magi ]; then
        copy_with_backup skill/magi "$OC_DIR/skills/magi" "skills/magi (agent skill)"
    fi
fi

# --- Claude Code / Codex CLI -----------------------------------------------
if [ "$WITH_OPENCODE" -eq 1 ] || [ "$CLAUDE_DETECTED" -eq 1 ] || [ "$CODEX_DETECTED" -eq 1 ]; then
    STAMP=${STAMP:-$(date +%Y%m%d-%H%M%S)}
    AGENT_ARGS=(scripts/install-agent-integrations.mjs
        --server "$ROOT/dist/mcp/server.js"
        --commands "$ROOT/integrations/opencode/commands/magi"
        --skill "$ROOT/skill/magi"
        --stamp "$STAMP")
    if [ "$WITH_OPENCODE" -eq 1 ]; then AGENT_ARGS+=(--opencode); fi
    if [ "$CLAUDE_DETECTED" -eq 1 ]; then AGENT_ARGS+=(--claude); fi
    if [ "$CODEX_DETECTED" -eq 1 ]; then AGENT_ARGS+=(--codex); fi
    if [ "$FORCE_AGENT_MCP" -eq 1 ]; then AGENT_ARGS+=(--force-agent-mcp); fi
    rc=0
    if node "${AGENT_ARGS[@]}"; then rc=0; else rc=$?; fi
    if [ "$rc" -eq 2 ]; then
        log warn "Claude Code / Codex configured with warnings (see output above)"
    elif [ "$rc" -ne 0 ]; then
        log warn "Claude Code / Codex integration failed (exit $rc)"
    else
        if [ "$WITH_OPENCODE" -eq 1 ]; then log ok "refreshed OpenCode /magi commands (absolute restart path)"; fi
        if [ "$CLAUDE_DETECTED" -eq 1 ]; then
            suffix=""
            [ "$CLAUDE_CLI" -eq 0 ] && suffix=" (config only; claude CLI not detected)"
            log ok "configured Claude Code (MCP + commands + skill)$suffix"
        fi
        if [ "$CODEX_DETECTED" -eq 1 ]; then
            suffix=""
            [ "$CODEX_CLI" -eq 0 ] && suffix=" (config only; codex CLI not detected)"
            log ok "configured Codex CLI (MCP + prompts + skill)$suffix"
        fi
    fi
else
    log skip "OpenCode/Claude Code/Codex integrations skipped"
fi

# --- VS Code extension ------------------------------------------------------
if [ "$SKIP_VSIX" -eq 0 ] && [ -n "$VSIX" ]; then
    if command -v code >/dev/null 2>&1; then
        if code --install-extension "$VSIX" --force; then
            log ok "installed VS Code extension: $(basename "$VSIX")"
        else
            log warn "VS Code extension install failed: $(basename "$VSIX")"
        fi
    else
        log warn "'code' CLI not found; install $(basename "$VSIX") via VS Code > Extensions > ... > Install from VSIX"
    fi
fi

# Windows users running under Git Bash need a Windows-style path in configs.
SHOW_ROOT="$ROOT"
if command -v cygpath >/dev/null 2>&1; then
    SHOW_ROOT=$(cygpath -w "$ROOT" 2>/dev/null || printf '%s' "$ROOT")
fi

cat <<EOF
[ok] MAGI is ready.

Next steps:
  1. Edit $ROOT/.env.local and set the three API keys.
  2. Register the MCP server in OpenCode (~/.config/opencode/opencode.jsonc):

     {
       "mcp": {
         "servers": {
           "magi": {
             "type": "local",
             "command": ["node", "$ESC_ROOT/dist/mcp/server.js", "--transport", "stdio"]
           }
         }
       }
     }

  3. Restart OpenCode. The /magi-* slash commands are already installed.
     Claude Code / Codex CLI were configured when detected.
  4. Use /magi-consult, /magi-review and /magi-restart.
     Standalone server commands:
       $ROOT/magi --transport stdio
       $ROOT/magi --transport http --port 8765
EOF
