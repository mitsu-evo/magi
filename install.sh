#!/usr/bin/env bash
# MAGI installer for macOS / Linux / WSL (and Git Bash on Windows).
#
# Sets up the MCP core / CLI:
#   1. prerequisites (Node.js 20+, npm; git only when cloning)
#   2. npm install + npm run build
#   3. .env.local from .env.local.example when missing (chmod 600)
#   4. optional: extension dependencies, offline tests
#
# It does NOT install secrets, extra MCP servers (headroom/blender/etc.) or
# touch your OpenCode config. The OpenCode snippet is printed at the end.
#
# Usage:
#   ./install.sh                      # run inside a checkout
#   ./install.sh --with-extension     # also install VS Code extension deps
#   ./install.sh --test               # also run the offline test suites
#   ./install.sh --check              # dry run: print what would happen
#   ./install.sh --dir ~/magi         # clone into this directory first
set -eu

REPO_URL="${MAGI_REPO_URL:-https://github.com/mitsu-evo/magi.git}"
TARGET_DIR=""
WITH_EXTENSION=0
CHECK_ONLY=0
RUN_TESTS=0
ALLOW_CLONE=1

usage() {
    cat <<'EOF'
Usage: ./install.sh [options]

  --dir <path>        clone into <path> (default: $HOME/.local/share/magi)
  --with-extension    also npm install the VS Code extension deps
  --no-extension      skip extension deps (default)
  --test              run offline tests (npm test, npm run mcp:smoke)
  --check, --dry-run  print actions without changing anything
  --no-clone          never clone; require an existing checkout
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
        --no-extension) WITH_EXTENSION=0; shift ;;
        --test) RUN_TESTS=1; shift ;;
        --check|--dry-run) CHECK_ONLY=1; shift ;;
        --no-clone) ALLOW_CLONE=0; shift ;;
        -h|--help) usage; exit 0 ;;
        *) usage; die "unknown option: $1" ;;
    esac
done

if [ -n "${BASH_SOURCE:-}" ] && [ -n "${BASH_SOURCE[0]:-}" ]; then
    SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
else
    SCRIPT_DIR=$(pwd)
fi

ROOT=""
if [ -f "$SCRIPT_DIR/package.json" ] && grep -q '"name"[[:space:]]*:[[:space:]]*"magi"' "$SCRIPT_DIR/package.json"; then
    ROOT="$SCRIPT_DIR"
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

if [ "$WITH_EXTENSION" -eq 1 ]; then
    log info "package the VS Code extension with: npm run ext:package"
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
  2. Start the MCP server:
       $ROOT/magi --transport stdio
       $ROOT/magi --transport http --port 8765
  3. Register it in OpenCode (~/.config/opencode/opencode.jsonc):

     {
       "mcp": {
         "servers": {
           "magi": {
             "type": "local",
             "command": ["node", "$SHOW_ROOT/dist/mcp/server.js", "--transport", "stdio"]
           }
         }
       }
     }

  4. Optional slash commands: copy integrations/opencode/commands/magi
     into ~/.config/opencode/commands/.
EOF
