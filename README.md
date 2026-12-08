# MAGI

**Three LLM advisors, one verdict.**

[日本語版 README はこちら](README_ja.md)

Three models with distinct priorities deliberate in parallel and return a
single structured answer: a consultation, alternative plans, a
multi-perspective audit, or a pre-flight vote on a destructive action.

Available as a **VS Code extension** and as an **MCP server** (stdio + HTTP),
both sharing one TypeScript core.

> **Clean-room implementation.** This project was written from scratch. It does
> not contain code, prompts or files from any other MAGI implementation; only
> the general concept (three advisors, one holding a stop) is shared.

## Why three

| Pattern | What it buys you |
|---|---|
| `review` | Independent reviewers fail on *different* blind spots. Three seats catch what one model consistently misses. |
| `veto` | Asymmetric risk: rejecting a safe action is cheap, approving a destructive one is not. One seat holds an unconditional stop. |
| `plan` | Diversity, not accuracy. A/B/C differ because the seats weigh trade-offs differently. |
| `consult` | You see *where the seats disagree*, not just one confident answer. |

It is **not** a replacement for a stronger single model on deep reasoning or
long-context work — see [When to use it](#when-to-use-it).

## The three seats

| Seat | Concern | Default model |
|---|---|---|
| **MELCHIOR-S** | Is it true? Evidence, falsifiability, edge cases | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | Is it safe? Harm, reversibility, **unconditional stop** | `hy4-flash` |
| **CASPER-K** | Is it workable? Effort, ergonomics, aesthetics | `z-ai/glm-5.3-flash` |

Any OpenAI-compatible endpoint and model can be substituted per seat.

## The four modes

| Mode | What it does | Use it for |
|---|---|---|
| **consult** | Merges three analyses, keeps the disagreements | Design decisions, sanity checks |
| **plan** | Three distinct approaches as A/B/C | Choosing an implementation path |
| **review** | Three-perspective audit with severities | Code, diffs, design docs |
| **veto** | Three votes; the second seat's rejection is final | Immediately before a destructive action |

## Requirements

- Node.js **20+**
- An API key for each provider you configure
- Optional: VS Code **1.90+** for the extension

## Quick start

```bash
git clone <this repo>
cd magi
npm install
npm install --prefix extension
cp .env.local.example .env.local    # then edit in your API keys
npm run build
```

`.env.local` is git-ignored and must never be committed.

### Verify without spending money

```bash
npm test            # 158 offline tests
npm run mcp:smoke   # MCP protocol over stdio + HTTP
```

## Layout

| Path | Purpose |
|---|---|
| `src/core/` | Transport-independent engine. No `vscode`, no HTTP. |
| `src/providers/` | OpenAI-compatible fetch client. |
| `src/mcp/` | Tool registry (`tools.ts`) and transports (`server.ts`). |
| `extension/` | VS Code extension shell (calls the core directly). |
| `scripts/` | Protocol smoke, security checks, benchmarks, CI gate. |
| `test/` | Offline unit and regression tests. |

## The MCP server (stdio / HTTP)

```bash
# stdio — spawned by the client
node dist/mcp/server.js --transport stdio

# HTTP — long-running, multiple clients
node dist/mcp/server.js --transport http --port 8765
```

- Default transport is `stdio`; default host is `127.0.0.1`
- Binding to a **non-loopback** host is refused unless `MAGI_MCP_TOKEN` is set
- HTTP is stateless: a fresh server and transport per request
- `GET /healthz` for liveness; diagnostics go to stderr only

### Tool reference

| Tool | Arguments | Returns |
|---|---|---|
| `magi_consult` | `topic`, `context?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?` | `{mode, verdict, votes}` |
| `magi_config` | `action` (`show`/`set`/`reload`), `key?`, `value?` | 設定の表示・変更・再読み込み |

The same structures feed the extension's Markdown output.

### Configuring from the chat UI

`magi_config` exposes the settings through the MCP server, so you can manage
them from any harness by asking in chat:

- "MAGIの設定を見せて" → `magi_config {action:"show"}`
- "MELCHIORのモデルをXに変えて" → `magi_config {action:"set", key:"MELCHIOR_MODEL", value:"X"}`

Rules: only non-secret keys (`<UNIT>_MODEL`, `<UNIT>_BASE_URL`,
`<UNIT>_MAX_TOKENS`, `<UNIT>_JSON_MODE`, `MAGI_ENV_FILE`) can be set, changes
are written to `.env.local` (comments preserved) and the server's config cache
is reloaded immediately. API keys are **never** accepted through this tool —
edit `.env.local` directly, or use the VS Code extension's
`MAGI: .env.local からAPIキーを取り込む` (SecretStorage).

Config file changes are picked up live by OpenCode; use `/reload` if a newly
added server does not appear.

## Installing into a harness

### VS Code extension

```bash
npm install --prefix extension
npm run ext:package
code --install-extension extension/magi-system-0.2.0.vsix
```

Commands: consultation, plan, review, veto, key setup, `.env.local` import,
history, output log. Keybindings `Ctrl+Alt+C/P/R`, plus an editor context menu
and a status bar entry. Results open as Markdown tabs and are kept in history.

Settings live under `magi.*` (`envFile`, `timeoutMs`, `openPreview`,
`saveResultsToWorkspace`, `historyEnabled`, `historyLimit`,
`reviewMinSeverity`, and per-seat `baseUrl` / `model` / `maxTokens`).
API keys are stored in SecretStorage, never in `settings.json`.

The extension calls the core directly — it does **not** need the MCP server.

### OpenCode

`%USERPROFILE%\.config\opencode\opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "command": "node",
        "args": ["<repo>/dist/mcp/server.js", "--transport", "stdio"],
        "enabled": true
      }
    }
  }
}
```

Or point it at the bundled launcher: `"command": "<repo>/magi.cmd", "args": []`.

For a shared HTTP instance:

```jsonc
{ "magi-http": { "url": "http://127.0.0.1:8765/mcp", "enabled": true } }
```

### Claude Code / Claude Desktop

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

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.magi]
command = "node"
args = ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
```

### Any HTTP-only client

```bash
export MAGI_MCP_TOKEN="a-long-random-string"   # required for non-loopback binds
node dist/mcp/server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL:    http://127.0.0.1:8765/mcp
Header: Authorization: Bearer <MAGI_MCP_TOKEN>
```

Requests carrying an `Origin` header (i.e. from a browser) are rejected, as are
requests whose `Host` is not loopback — a DNS-rebinding defence.

## When to use it

| Task | Worth the cost? |
|---|---|
| Code review before a commit or merge | **Yes** |
| A destructive action you cannot undo | **Yes** — but only then |
| Design decisions with real trade-offs | Yes |
| Brainstorming alternatives | Yes |
| Writing the code itself | No — one model in a tight loop is faster |
| Debugging with evidence in hand | No — use logs and tests first |
| Simple questions, typos, mechanical renames | No |

`consult` costs four model requests (three seats plus synthesis); `plan` and
`review` cost three. Treat it as a **gate for expensive mistakes**, not a
default tool.

## Security

The tool sends your source code to third-party models, so the controls matter.
Implemented:

| Control | Behaviour |
|---|---|
| Fail-closed veto | An unavailable or unparseable second seat yields `REJECT` |
| Fail-closed JSON | Repaired or extracted output can never read as `ok`; unknown severities are treated as `high` |
| Empty content | Never treated as success |
| HTTPS + allow-list | Unknown hosts refused; redirects rejected |
| Host / Origin check | DNS rebinding and browser-originated requests rejected |
| Input limits | 2 MB body, subject 60 K, topic 8 K, context 20 K characters |
| Concurrency | 4 in-flight requests, then 503 |
| Error handling | Generic client errors; masked detail in the log |
| Secrets | SecretStorage, key-value masking, overwrite confirmation |
| Headers | OpenCode session headers sent only to `opencode.ai` |

See [SECURITY.md](SECURITY.md) for the full threat model.

## Development

```bash
npm run build           # core + dist/mcp
npm test                # 158 offline tests
npm run mcp:smoke       # protocol check, no LLM calls
npm run mcp:security    # HTTP auth / Host / Origin / body caps
npm run compress:bench  # compression profile (node --expose-gc)
npm run ci:review       # gated diff review for CI
npm run mcp:live        # real API call (costs money)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the invariants the code must keep,
and [CHANGELOG.md](CHANGELOG.md) for the change history.

[日本語版 README](README_ja.md) also available.

## License

[MIT](LICENSE).
