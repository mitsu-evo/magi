# Contributing

Thanks for taking a look. This project is a small, self-contained TypeScript
codebase; the fastest way to be useful is to run the tests before changing
anything.

## Setup

```bash
git clone <this repo>
cd magi
npm install
npm install --prefix extension
cp .env.local.example .env.local   # then fill in your API keys (never commit it)
npm run build
npm test
```

`.env.local` is git-ignored. If you ever see it staged, run
`git reset HEAD .env.local` and check your tooling.

## Project layout

| Path | Purpose |
|---|---|
| `src/core/` | Transport-independent deliberation engine. No `vscode`, no HTTP. |
| `src/providers/` | OpenAI-compatible HTTP client (fetch only). |
| `src/mcp/` | MCP server: tool registry (`tools.ts`) + transports (`server.ts`). |
| `extension/` | VS Code extension shell. Imports the core directly. |
| `scripts/` | Protocol smoke, security checks, benchmarks, CI gate. |
| `test/` | Unit and regression tests (offline, fake `fetch`). |

## Rules the code must keep

These are not style preferences; they are the invariants that make the tool
safe to point at a codebase:

1. **Fail closed.** A failed, truncated, repaired or unparseable model reply
   must never be reported as a clean pass. `veto` in particular treats a
   missing or damaged second-seat answer as `REJECT`.
2. **Untrusted input is bounded.** Every network entry point caps body size
   and concurrency; every tool argument has a maximum length.
3. **Secrets stay out of logs and errors.** Error messages returned to
   clients are generic; details go to the redacted server log.
4. **No new dependencies without a reason.** `@modelcontextprotocol/sdk` and
   `zod` are the only runtime dependencies; keep it that way if possible.
5. **Pure functions stay testable.** `json.ts`, `veto.ts`, `review.ts`,
   `compress.ts` and `envfile.ts` must not import network or editor APIs.

## Testing

```bash
npm test              # fast, offline
npm run mcp:smoke     # MCP protocol over stdio + http (no LLM calls)
npm run mcp:security  # HTTP auth, Host/Origin, body caps
npm run compress:bench -- --expose-gc   # memory profile of compression
```

`npm run mcp:live` and `npm run smoke` call real provider APIs and cost
money; run them only when you are changing request construction.

## Pull requests

- Keep the diff focused; the project prefers small, reviewable changes.
- Add a test for every behaviour change, especially anything touching
  failure handling.
- Update `README.md` when you add a command, setting or tool.
- The project runs a gated MAGI review in CI: changes under 40 changed lines
  are skipped, anything else is reviewed and only a `critical` verdict
  blocks the merge.

## Reporting problems

Open an issue with the command you ran, the output you saw, and whether the
failure involved an API call. Do **not** paste API keys, `.env.local` contents
or full provider responses.
