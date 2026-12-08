# MAGI

**Flash-class models, near-frontier review accuracy — three API-driven LLM advisors, one verdict.**

1. [Overview](#1-overview)
2. [Installation](#2-installation)
3. [Usage](#3-usage)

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

### 2.2 Build from source

```bash
git clone <this repo>
cd magi
npm install
npm install --prefix extension
npm run build
```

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

### 2.4 Verify without spending money

```bash
npm test             # 158 offline tests
npm run mcp:smoke    # MCP protocol over stdio + HTTP
npm run mcp:security # HTTP auth / Host / Origin / body caps
```

### 2.5 VS Code extension

```bash
npm run ext:package
code --install-extension extension/magi-system-0.2.0.vsix
```

Commands: consult, plan, review, veto, key setup, `.env.local` import, history,
output log. Keybindings `Ctrl+Alt+C/P/R`, plus an editor context menu and a
status bar entry. Settings live under `magi.*` in `settings.json`; API keys go
to SecretStorage. The extension calls the core directly — the MCP server is
**not** needed for it.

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
`/magi-config`, `/magi-doctor`, `/magi-transport`) ship in
[`integrations/opencode/commands/`](integrations/opencode/commands) — copy the
`magi` folder into `~/.config/opencode/commands/`. Config changes are picked up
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
concurrency at 4 requests.

---

## 3. Usage

### 3.1 MCP tool reference

| Tool | Arguments | Returns |
|---|---|---|
| `magi_consult` | `topic`, `context?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?` | `{mode, verdict, votes}` |
| `magi_config` | `action` (`show`/`set`/`reload`), `key?`, `value?` | Settings display / change / reload |

Input limits: `subject` 60 K, `topic` 8 K, `context` 20 K characters; review
subjects above 45 K are auto-compressed (risk comments kept, omissions
declared).

### 3.2 Configure from the chat UI

`magi_config` makes settings part of the conversation, in any harness:

- "MAGIの設定を見せて" → `magi_config {action:"show"}`
- "MELCHIORのモデルをXに変えて" → `magi_config {action:"set", key:"MELCHIOR_MODEL", value:"X"}`
- "OpenCode用の設定を出して" → `magi_config {action:"snippet", key:"opencode", value:"stdio"}`

Rules: only non-secret keys are settable (`<UNIT>_MODEL`, `<UNIT>_BASE_URL`,
`<UNIT>_MAX_TOKENS`, `<UNIT>_JSON_MODE`, `MAGI_ENV_FILE`), changes are written
to `.env.local` (comments preserved) and applied immediately. API keys are
**never** accepted through model context — edit `.env.local` or use the VS
Code extension's SecretStorage import.

### 3.2.1 Switching stdio ↔ http with one button

**VS Code** — status bar `📢 MAGI` → menu, or the palette:

| Command | What it does |
|---|---|
| `MAGI: MCPトランスポートを切替` | Flips `magi.mcp.transport` (stdio ↔ http); offers to start/stop the HTTP server accordingly |
| `MAGI: MCP HTTPサーバーを起動 / 停止` | Runs `node dist/mcp/server.js --transport http` as a managed child process; the status bar shows `📡 MAGI http` while it runs |
| `MAGI: MCP設定スニペットをコピー` | Pick a destination (OpenCode / Claude Desktop / Claude Code / Codex / HTTP URL) — the matching config snippet for the current transport is copied to the clipboard, ready to paste into the target JSON |
| `MAGI: MCP導入ガイドを開く` | Opens a settings-style panel showing **all harness snippets at once**, with a transport toggle and a copy button per block |

Related settings: `magi.mcp.transport`, `magi.mcp.host`, `magi.mcp.port`,
`magi.mcp.serverPath` (defaults to `<repo>/dist/mcp/server.js`).

**OpenCode** — `/magi-transport stdio|http` (ships in
`integrations/opencode/commands/`): flips the `disabled` flags between the
`magi` (stdio) and `magi-http` (http) entries in `opencode.jsonc`, then asks
you to run `/reload`. Or use the built-in `/mcps` panel to connect/disconnect.

Snippets are also available from any harness via
`magi_config {action:"snippet", key:"<target>", value:"<transport>"}`.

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
| Fail-closed veto | Second seat unavailable/unparseable → `REJECT` |
| Fail-closed JSON | Repaired output never reads as `ok`; unknown severities are `high` |
| HTTPS + allow-list | Unknown hosts refused; redirects rejected |
| Host / Origin check | DNS rebinding and browser-originated requests rejected |
| Input limits | 2 MB body; subject 60 K / topic 8 K / context 20 K |
| Concurrency | 4 in-flight, then 503 |
| Error handling | Generic client errors; masked details in the log |
| Secrets | SecretStorage, key-value masking, overwrite confirmation |
| Headers | OpenCode session headers only to `opencode.ai` |

Full threat model: [SECURITY.md](SECURITY.md).

### 3.6 Development

```bash
npm run build           # core + dist/mcp
npm test                # 158 offline tests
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
