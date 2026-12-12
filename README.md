# MAGI

**Flash-class models, near-frontier review accuracy — three API-driven LLM advisors, one verdict.**

1. [Overview](#1-overview)
2. [Installation](#2-installation)
3. [Usage](#3-usage)

**Japanese README**: [README_ja.md](README_ja.md) — 日本語版はこちら。

---

## 1. Overview

MAGI is a **coding-accuracy booster for small "flash-class" models**.

Flash models (DeepSeek Flash, Gemini Flash, GLM Flash, local Qwen…) are fast
and nearly free, which makes them ideal for agent loops — but each one alone
misses different defects and agrees too easily with your own framing. MAGI puts
**three of them in parallel, with different priorities**, and merges their
output with fail-closed rules. The result: review/plan/veto quality that
approaches a much larger model, at roughly **a third of the cost** of calling
that model once.

**Key characteristics**

| Characteristic | What it means in practice |
|---|---|
| **Pure API usage** | Every seat talks to any OpenAI-compatible endpoint over plain HTTPS — hosted providers, OpenCode inference, or a local Ollama. No model runtime is bundled; you bring the keys. |
| **Built for coding tasks** | Four modes map onto real workflow gates: `review` before commits, `plan` before implementation, `consult` for design, `veto` before destructive actions. |
| **Structured output enforced** | `response_format: json_object` is requested by default, non-JSON replies are retried once, and truncated JSON is repaired and flagged. Flash models become reliable structured-output sources. |
| **Fail-closed aggregation** | A truncated, repaired or missing reply can never read as "ok". Unknown severities are treated as `high`. The second seat's rejection vetoes destructive actions even if it dies mid-call. |
| **One core, three surfaces** | The same TypeScript core powers a **VS Code extension** and an **MCP server** (stdio + stateless HTTP), plus a CI gate script. |

### The VS Code sidebar (MAGI window)

The extension ships a full deliberation UI in the activity-bar MAGI view:

- **Session tabs** — every run gets a tab; deliberations run **in parallel** and
  each tab shows its own live progress (per-seat 🔄/✅/⚠️ states, consult
  synthesis, veto verdict). Runs started from other clients (e.g. OpenCode via
  the MCP server's `GET /live`) appear as tabs too.
- **Input bar** at the bottom, Kilo Code-style density:
  - **＋ 新規セッション** above the text box (`Ctrl+Enter` to submit)
  - a **mode** picker (相談 / 立案 / 審査 / 否決) and, immediately to its right,
    a **profile** picker (`flash` / `balanced` / `frontier`; `base` means legacy config)
  - one **model picker per seat** (M / B / C), populated from the selected
    profile's endpoint `GET /models`, plus a **推論強度 (reasoning effort)** toggle row per seat —
    sent as `reasoning_effort` where the provider supports it
  - a **settings page** (gear icon) with per-seat URL / model / API key fields
- **Result panel**: finished runs open as a rendered webview (tables, lists,
  code blocks) with **save as Markdown** / **copy** buttons; history reopens
  the same way.
- Commands (consult/plan/review/veto/history/log) are also on the tab
  toolbar and the status-bar menu.

Key/URL pairing is enforced: a key is only ever sent to the endpoint it was
configured for (settings key → settings URL, env key → env URL, SecretStorage
key → built-in URL only), and the deliberation path and the model-list fetch
share one rule.

### The three seats

| Seat | Concern | Default model |
|---|---|---|
| **MELCHIOR-S** | Is it true? Evidence, falsifiability, edge cases | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | Is it safe? Harm, reversibility, **unconditional stop** | `hy4-flash` |
| **CASPER-K** | Is it workable? Effort, ergonomics, aesthetics | `z-ai/glm-5.3-flash` |

### The four modes

| Mode | What it does | Use it for |
|---|---|---|
| **consult** | Merges three analyses and keeps the disagreements | Design decisions, sanity checks |
| **plan** | Three distinct approaches as A/B/C | Choosing an implementation path |
| **review** | Three-perspective audit with severities | Code, diffs, design docs |
| **veto** | Three votes; the second seat's rejection is final | Immediately before a destructive action |

### Honest limits

It is **not** a replacement for a frontier model on deep reasoning or
long-context work. `consult` costs four model requests (three seats plus
synthesis), `plan` and `review` three. See [3.3 When to use it](#33-when-to-use-it).

> **Clean-room implementation.** Written from scratch; contains no code,
> prompts or files from any other MAGI implementation.

---

## 2. Installation

### 2.1 Requirements

- Node.js **20+**
- One API key per configured provider (any OpenAI-compatible endpoint)
- Optional: VS Code **1.90+** for the extension

### 2.2 Installation (build from source)

MAGI runs on Node.js 20+. Pick one of the two methods below. Both leave only
one manual step: putting your API keys into `.env.local`.

#### Method A: command line (recommended)

Open a terminal (macOS/Linux/WSL) or PowerShell (Windows):

```bash
git clone https://github.com/mitsu-evo/magi.git
cd magi
./magi-setup/install.sh
```

On Windows PowerShell:

```powershell
git clone https://github.com/mitsu-evo/magi.git
cd magi
powershell -ExecutionPolicy Bypass -File .\magi-setup\magi-setup.ps1
```

That single command:

1. checks Node.js 20+
2. runs `npm install` and `npm run build`
3. creates `.env.local` when missing (keys are added later)
4. agent integrations when detected:
   OpenCode (`mcp.servers.magi` + commands/skill), Claude Code (user-scope
   MCP + commands/skill), Codex CLI (`config.toml` MCP + prompts/skill)
5. installs `magi.vsix` into VS Code when the `code` CLI is available

If something looks wrong, add `--check` (`-Check` on Windows) to see what
would happen without changing anything.

#### Method B: GUI (mouse-driven)

1. On the GitHub repo page, click the green **Code** button → **Download ZIP**
2. Extract the ZIP (right-click → Extract All, etc.)
3. **Windows**: double-click `magi-setup\magi-setup.exe` in the extracted folder
   - If SmartScreen appears, choose **More info → Run anyway**
   - A console window opens and the install runs automatically
4. **macOS / Linux**: open a terminal in the extracted folder (`magi-main` etc.)
   and run:

   ```bash
   bash ./magi-setup/install.sh
   ```

   - The terminal must be in the folder that contains `magi-setup` (the repo root).
     Check with `ls`.
   - macOS: right-click the folder → "New Terminal at Folder"
   - Linux: right-click inside the folder → "Open in Terminal"
   - Use `bash` explicitly: ZIP downloads may not carry the executable bit
   - Double-clicking the `.sh` file does nothing
5. **VS Code extension only, via GUI**:
   Extensions view → "..." menu → **Install from VSIX...** →
   pick `magi-setup/magi.vsix` from the extracted folder
6. **Add API keys**: open `.env.local` in Notepad / VS Code and replace the
   three keys, then save. You can also use `MAGI: APIキーを設定` from the
   extension.

#### Manual build (advanced)

If you prefer to run everything yourself:

```bash
npm install
npm install --prefix extension
npm run build
```

Then copy `.env.local.example` to `.env.local` and, for OpenCode, register the
MCP server manually in `~/.config/opencode/opencode.jsonc`.

### 2.3 Configure providers

```bash
cp .env.local.example .env.local   # then edit in your API keys
```

`.env.local` is git-ignored and never committed. Precedence: real environment
variables win over the file; in VS Code, SecretStorage wins over both. Any
OpenAI-compatible endpoint works, including a local one:

```dotenv
MELCHIOR_BASE_URL=http://127.0.0.1:11434/v1
MELCHIOR_API_KEY=ollama
MELCHIOR_MODEL=qwen3:14b
```

#### 2.3.1 Named model profiles (MCP)

Define cost/quality profiles in the same `.env.local`. The existing `<UNIT>_*`
entries are the base; a profile overrides only the fields it defines and inherits
everything else, including credentials.

```dotenv
# Explicit registry: lowercase letters, digits and underscores, up to 32 chars
MAGI_PROFILES=flash,balanced,frontier
# Default when an MCP call omits `profile`
MAGI_PROFILE=flash

MAGI_PROFILE_FLASH_MELCHIOR_MODEL=deepseek-v4.1-flash
MAGI_PROFILE_FLASH_BALTHASAR_MODEL=hy4-flash
MAGI_PROFILE_FLASH_CASPER_MODEL=z-ai/glm-5.3-flash
MAGI_PROFILE_BALANCED_MELCHIOR_MODEL=<your-balanced-model>
MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=<your-frontier-model>
# Define BALTHASAR / CASPER in the same way
```

Keys use `MAGI_PROFILE_<PROFILE>_<UNIT>_<FIELD>`, where `FIELD` is `MODEL`,
`BASE_URL`, `API_KEY`, `MAX_TOKENS` or `JSON_MODE`. Precedence is **profile >
base > built-in default**, with real environment variables winning over the file
within each layer. An unregistered name is an error rather than a silent fallback.

Select a profile per call on all four deliberation tools:

```jsonc
magi_review { "subject": "code to review", "profile": "flash" }
magi_consult { "topic": "important design decision", "profile": "frontier" }
magi_config { "action": "profiles" }
magi_config { "action": "show", "profile": "balanced" }
magi_config {
  "action": "set", "profile": "frontier",
  "key": "MELCHIOR_MODEL", "value": "your-frontier-model"
}
```

With an MCP-capable agent you do not need to type these JSON calls yourself:
ask "review this diff with the frontier profile" and the agent supplies the
argument. See [3.2.2](#322-switching-model-profiles-in-conversation) for
conversational usage.

By default `set` writes to the **active default profile**, matching `show`; use
`"target": "base"` to change the legacy base entries. `value: ""` deletes a key:
clearing `MAGI_PROFILE` restores legacy mode, and deleting a profile override
falls back to the base value. `profiles` includes model/MAX_TOKENS/JSON_MODE for
each profile, and `show` reports the origin of every value (`profile_env`,
`profile_file`, `base_env`, `base_file` or `default`).

**Endpoint credential guard:** a profile must define `BASE_URL` and `API_KEY` as
a pair. Defining only one is rejected, even when the URL equals the base URL.
This prevents a profile-specific key from being sent to an unintended inherited
endpoint. Set profile URL/key pairs with the VS Code SecretStorage import (or
`.env.local` for the secret value; secret writes through MCP remain forbidden).
`MAGI_PROFILE` defaults MCP calls only; existing
unprofiled VS Code and direct-core calls retain legacy behaviour. An unregistered
`MAGI_PROFILE` is reported at startup and through `defaultProfileError` in
`magi_config {action:"profiles"}`.

### 2.4 Verify without spending money

```bash
npm test             # 257 offline tests
npm run mcp:smoke    # MCP protocol over stdio + HTTP
npm run mcp:security # HTTP auth / Host / Origin / body caps
```

### 2.5 VS Code extension

A prebuilt package ships in [`magi-setup/magi.vsix`](magi-setup/magi.vsix).
`magi-setup/install.sh` and `magi-setup/magi-setup.ps1` install it automatically
when the `code` CLI is on PATH (`--skip-extension` / `-SkipExtension` to opt out).

```bash
code --install-extension magi-setup/magi.vsix   # or: VS Code > Extensions > ... > Install from VSIX

# rebuild from source instead:
npm run ext:package
code --install-extension extension/magi-0.3.0.vsix
```

Commands: consult, plan, review, veto, key setup, `.env.local` import, history,
output log, **SKILL.md installer** (for MCP-capable agents), plus the sidebar
deliberation window described in [1. Overview](#1-overview). Keybindings
`Ctrl+Alt+C/P/R`, an editor context menu and a status bar entry. Settings live
under `magi.*` in `settings.json`. **Recommended key storage is
SecretStorage** (`MAGI: APIキーを設定`); the extension also accepts a
`machine`-scoped `magi.<unit>.apiKey` settings entry, which is stored in
**plaintext** in your user settings, never synced by Settings Sync, and must
never be placed in workspace/shared settings. The extension calls the core
directly — the MCP server is **not** needed for it.

### 2.6 OpenCode

`~/.config/opencode/opencode.jsonc` — note the V2 shape (`type: "local"`,
`command` as an **array**). A V1-shaped `command` string makes OpenCode silently
drop the whole `mcp` section:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "type": "local",
        "command": ["node", "<repo>/dist/mcp/server.js", "--transport", "stdio"]
      }
    }
  }
}
```

Slash commands (`/magi-plan`, `/magi-review`, `/magi-consult`, `/magi-veto`,
`/magi-config`, `/magi-doctor`, `/magi-transport`, `/magi-restart`) ship in
[`integrations/opencode/commands/`](integrations/opencode/commands) — copy the
`magi` folder into `~/.config/opencode/commands/`. `/magi-restart` verifies the
PID and command line before stopping and restarting only the MAGI HTTP server. Config changes are picked up
live; run `/reload` if needed.

**Switching transports from the OpenCode UI**: register both entries (`magi`
stdio as shown, and `magi-http` remote with `"disabled": true`), then run
`/magi-transport stdio|http` — the agent flips the `disabled` flags in
`opencode.jsonc` and you run `/reload`. Alternatively toggle connection state
from the built-in `/mcps` panel.

For a shared HTTP instance instead:

```jsonc
{ "magi-http": { "type": "remote", "url": "http://127.0.0.1:8765/mcp" } }
```

### 2.7 Claude Code / Claude Desktop

```json
{
  "mcpServers": {
    "magi": {
      "command": "node",
      "args": ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
    }
  }
}
```

### 2.8 Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.magi]
command = "node"
args = ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
```

### 2.9 HTTP-only clients

```bash
export MAGI_MCP_TOKEN="a-long-random-string"   # required for non-loopback binds
node dist/mcp/server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL:    http://127.0.0.1:8765/mcp
Header: Authorization: Bearer <MAGI_MCP_TOKEN>
```

Browser-originated requests (`Origin` header) and non-loopback `Host` headers
are rejected — a DNS-rebinding defence. Bodies are capped at 2 MB and
concurrency at 4 requests. **HTTP disables `magi_config` set/reload by default**
so a shared client cannot rewrite `.env.local` or another client's default
profile. Do not enable `--allow-config-write` on the resident server; when a
non-secret setting must change, `scripts/config-write.mjs` starts a temporary
loopback server, performs the change, and stops it.

---

## 3. Usage

### 3.1 MCP tool reference

| Tool | Arguments | Returns |
|---|---|---|
| `magi_consult` | `topic`, `context?`, `sessionId?`, `profile?`, `participants?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?`, `sessionId?`, `profile?`, `participants?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?`, `sessionId?`, `profile?`, `participants?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?`, `sessionId?`, `profile?`, `participants?` | `{mode, verdict, votes}` |
| `magi_live` | `sessionId?` | All session progress (or one session) |
| `magi_config` | `action` (`profiles`/`show`/`set`/`reload`/`snippet`), `profile?`, `target?`, `key?`, `value?` | Profile/settings display, change and reload |

Input limits: `subject` 60 K, `topic` 8 K, `context` 20 K characters; review
subjects above 45 K are auto-compressed (risk comments kept, omissions
declared). `sessionId` names a live session so parallel runs stay apart;
`participants` narrows the run to a subset of the three seats (veto always
keeps BALTHASAR — the veto seat cannot be deselected).

### 3.2 Configure from the chat UI

`magi_config` makes settings part of the conversation, in any harness:

- "MAGIの設定を見せて" → `magi_config {action:"show"}`
- "MELCHIORのモデルをXに変えて" → `scripts\config-write.mjs --key MELCHIOR_MODEL --value X`
- "OpenCode用の設定を出して" → `magi_config {action:"snippet", key:"opencode", value:"stdio"}`

Rules: do not hand-edit `.env.local` for ordinary settings. Use the one-shot
writer, which starts a temporary loopback server with `--allow-config-write`,
runs `magi_config set` → `reload` → `show`, and stops it:

```powershell
node <repo>\scripts\config-write.mjs --key MAGI_PROFILE --value balanced
node <repo>\scripts\config-write.mjs --key MELCHIOR_MODEL --value deepseek-v4.1-flash --profile balanced
node <repo>\scripts\config-write.mjs --key CASPER_MAX_TOKENS --delete
```

It accepts only non-secret settings (`MAGI_PROFILE`, `<UNIT>_MODEL`,
`<UNIT>_MAX_TOKENS`, `<UNIT>_JSON_MODE`). Changes are written atomically to
`.env.local` (comments, line endings and the original byte encoding preserved)
and applied to new calls. `--target` is for `<UNIT>_*` only; do not combine it
with `MAGI_PROFILE`. `<UNIT>_BASE_URL` and `<UNIT>_API_KEY` are not handled by
this path: use the VS Code SecretStorage import for API key **values**
(`.env.local` editing is the last resort). The resident HTTP server keeps
set/reload disabled; never run it with `--allow-config-write`.

### 3.2.1 Switching stdio ↔ http with one button

**VS Code** — status bar `📢 MAGI` → menu, or the palette:

| Command | What it does |
|---|---|
| `MAGI: MCPトランスポートを切替` | Flips `magi.mcp.transport` (stdio ↔ http); offers to start/stop the HTTP server accordingly |
| `MAGI: MCP HTTPサーバーを起動 / 停止` | Runs `node dist/mcp/server.js --transport http` as a **detached process** that survives the VS Code exit; run state is detected via `/healthz`, stderr is logged to `~/.magi/logs/magi-http.err.log`, and the PID is recorded. Stop verifies the target before killing: only a process whose command line is the MAGI `server.js` (or the recorded PID) is stopped — an unrelated listener on that port is **refused**, not killed. The server binds to loopback unless `magi.mcp.host` is explicitly changed (non-loopback requires `MAGI_MCP_TOKEN`), and the actual bind is logged at startup. |
| `MAGI: MCP HTTPサーバーを再起動` | Safely stops the running server, waits for the port to close, then starts it again on the same host and port. If it was not running, it simply starts it. Use this to apply API key/URL changes or server settings. Ordinary profile changes use the one-shot `scripts/config-write.mjs` instead. |
| `MAGI: MCP設定スニペットをコピー` | Pick a destination (OpenCode / Claude Desktop / Claude Code / Codex / HTTP URL) — the matching config snippet for the current transport is copied to the clipboard, ready to paste into the target JSON |
| `MAGI: MCP導入ガイドを開く` | Opens a settings-style panel showing **all harness snippets at once**, with a transport toggle and a copy button per block |
| `MAGI: 審議パネルを開く` | Focuses the sidebar deliberation window |

Related settings: `magi.mcp.transport`, `magi.mcp.host`, `magi.mcp.port`,
`magi.mcp.serverPath` (defaults to `<repo>/dist/mcp/server.js`).

**OpenCode** — `/magi-transport stdio|http` (ships in
`integrations/opencode/commands/`): flips the `disabled` flags between the
`magi` (stdio) and `magi-http` (http) entries in `opencode.jsonc`, then asks
you to run `/reload`. Or use the built-in `/mcps` panel to connect/disconnect.
After API key/URL changes, use `/magi-restart` (or `npm run mcp:restart`) to
restart the resident HTTP server safely. Ordinary profile changes use the
one-shot `scripts/config-write.mjs` and do not require this restart.

Snippets are also available from any harness via
`magi_config {action:"snippet", key:"<target>", value:"<transport>"}`.

### 3.2.2 Switching model profiles in conversation

You do not need to type JSON to switch profiles. With an MCP-capable agent, ask
in natural language and the agent adds the `profile` argument:

- "Review this diff with the **frontier** profile"
  → `magi_review {subject:"...", profile:"frontier"}`
- "Consult the **balanced** profile on this design decision"
  → `magi_consult {topic:"...", profile:"balanced"}`
- "Use **frontier** for this destructive-action veto"
  → `magi_veto {action:"...", profile:"frontier"}`
- "Show the MAGI settings" → `magi_config {action:"show"}`
- "List the MAGI profiles" → `magi_config {action:"profiles"}`

Calls that omit `profile` use the default `MAGI_PROFILE` from `.env.local`.

| Use case | Profile |
|---|---|
| Routine review or quick check | `flash` |
| Pre-commit review, design discussion, ordinary plan | `balanced` |
| Important architecture decision, pre-release review | `frontier` |
| Veto before an irreversible action | `frontier` |
| Not specified | `MAGI_PROFILE` default |

To change the default, use the one-shot writer (do not hand-edit `.env.local`):

```powershell
node <repo>\scripts\config-write.mjs --key MAGI_PROFILE --value balanced
```

It starts a temporary loopback server, performs the change, and stops it. Verify
with `magi_config {action:"show"}`. If the resident server does not pick up the
file change, run `/magi-restart` (or `npm run mcp:restart`) *without*
`--allow-config-write`. Over stdio,
`magi_config {action:"set", key:"MAGI_PROFILE", value:"balanced"}` is also
available. Never leave a resident HTTP server running with config writes enabled.

**Bundled slash-command limitation:** `/magi-review` and the other commands do
not currently parse `--profile` explicitly. State "with the frontier profile"
in the request, or ask the agent to call `magi_review` directly. The commands can
be extended to support `--profile` if needed.

**Manual interaction is required when:**

- calling the HTTP API directly without an MCP agent;
- the agent does not select a MAGI tool;
- the HTTP server is read-only and you need a non-secret config change
  (`node <repo>\scripts\config-write.mjs ...`; do not enable config writes on the
  resident server);
- changing API key values (use the VS Code SecretStorage import; `.env.local`
  editing is the last resort).

### 3.3 When to use it

| Task | Worth the cost? |
|---|---|
| Code review before a commit or merge | **Yes** |
| A destructive action you cannot undo | **Yes** — but only then |
| Design decisions with real trade-offs | Yes |
| Brainstorming alternatives | Yes |
| Writing the code itself | No — one model in a tight loop is faster |
| Debugging with evidence in hand | No — logs and tests first |
| Simple questions, typos, mechanical renames | No |

Treat it as a **gate for expensive mistakes**, not a default tool.

### 3.4 CI gate

`npm run ci:review` reviews the diff before it lands, with cost gates first:
a secret-looking diff fails closed before any provider is contacted, diffs
under 40 changed lines are skipped, and only a `critical` verdict fails the
job. Example workflow: [.github/workflows/ci.yml](.github/workflows/ci.yml).

### 3.5 Security

Source code leaves the machine, so the boundaries are implemented, not
aspirational:

| Control | Behaviour |
|---|---|
| Fail-closed veto | Second seat unavailable/unparseable → `REJECT`; the veto seat is enforced in the core even when `participants` narrows the run |
| Fail-closed JSON | Repaired output never reads as `ok`; unknown severities are `high` |
| HTTPS + allow-list | Unknown hosts refused; redirects rejected |
| Host / Origin check | DNS rebinding and browser-originated requests rejected |
| Input limits | 2 MB body; subject 60 K / topic 8 K / context 20 K |
| Concurrency | 4 in-flight, then 503 |
| Error handling | Generic client errors; masked details in the log |
| Secrets | SecretStorage, key-value masking, overwrite confirmation; a key is never sent to an endpoint it was not configured for (enforced for both deliberation runs and model-list fetches) |
| Headers | OpenCode session headers only to `opencode.ai` |

Full threat model: [SECURITY.md](SECURITY.md).

### 3.6 Development

```bash
npm run build           # core + dist/mcp
npm test                # 191 offline tests (core) + 66 extension tests
npm run mcp:smoke       # protocol check, no LLM calls
npm run mcp:security    # HTTP auth / Host / Origin / body caps
npm run compress:bench  # compression profile (node --expose-gc)
npm run ci:review       # gated diff review for CI
npm run mcp:live        # real API call (costs money)
```

Invariants the code must keep: [CONTRIBUTING.md](CONTRIBUTING.md).
Change history: [CHANGELOG.md](CHANGELOG.md).
[日本語版 README](README_ja.md).

## License

[MIT](LICENSE).
