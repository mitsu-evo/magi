# Changelog

All notable changes to this project are documented here.
This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-12

### Added
- Named MCP configuration profiles (`MAGI_PROFILES`, `MAGI_PROFILE` and
  `MAGI_PROFILE_<NAME>_<UNIT>_<FIELD>`), selectable per deliberation call with
  the optional `profile` argument. Includes profile-aware caching, `magi_config`
  discovery/show/set support, legacy fallback and endpoint/API-key pairing
  protection.
- VS Code sidebar: a profile picker next to the mode picker. The selected
  profile drives config resolution, per-seat model lists, reasoning-effort
  support and the live-session metadata.
- VS Code command `MAGI: MCP HTTPサーバーを再起動`: stops the verified MAGI
  HTTP process, waits for the port to close, then starts it again. Also listed
  in the status-bar menu.
- OpenCode `/magi-restart` command and `npm run mcp:restart`: verify the
  listener's command line, stop only the MAGI HTTP server, restart it detached
  and wait for `/healthz`. Supports `--dry-run`, `--port`, `--host` and
  `--allow-config-write`.
- `scripts/config-write.mjs` and `npm run mcp:config-write`: one-shot config
  writer. It starts a temporary loopback server with `--allow-config-write`,
  runs `magi_config set` → `reload` → `show`, and always stops it. Resident
  servers never need config-write mode.
- Setup installers now verify and install the complete `/magi-*` command set
  (8 commands including `/magi-restart`) and warn when a source command is
  missing. `magi-setup.exe` was rebuilt from the updated PowerShell installer.
- Setup now supports Claude Code and Codex CLI when detected (or forced with
  `-WithClaudeCode`/`-WithCodex`): user-scope MCP configuration, command/prompt
  copies, and skills. Claude uses `~/.claude.json`; Codex uses
  `~/.codex/config.toml`, `~/.codex/prompts` and both documented skill scopes.

### Security
- Restart tooling uses exact command-line argument matching, platform-aware
  case handling, loopback-only config-write mode, IPv6-safe health URLs,
  explicit `lsof` failures, log rotation and failed-start cleanup.
- Config writes preserve the original byte encoding of untouched `.env.local`
  lines (CP932/Shift-JIS comments survive), use CRLF when the file uses it, and
  reject API key values and profile-specific BASE_URL/API_KEY pairs. Profile
  changes use the one-shot temporary server, not hand-editing `.env.local` and
  not a resident `--allow-config-write` server.
- Claude/Codex installers now require all source arguments, reject repository
  roots, preserve config modes, use atomic writes, validate TOML structurally,
  detect stale MCP entries, support `--force-agent-mcp`, and roll back directory
  swaps on failure.
- Extension icon (`magi_icon.png`): MAGI motif with three hexagon panels,
  shown in the Extensions view and Marketplace listing.
- Activity bar icon redrawn as a monochrome three-hexagon triangle.
- MCP server advertises its icon in `initialize` (`serverInfo.icons`, 64x64
  PNG data URI) and a `title`.
- Harness installation guide (VS Code, OpenCode, Claude Code/Desktop, Codex CLI).

### Changed
- `.env.local` resolution is now relative to the repository (or `MAGI_ENV_FILE`),
  so a checkout works from any directory.
- HTTP `magi_config` set/reload is disabled unless the server is started with
  `--allow-config-write`.
- `magi_config set` targets the active default profile; `target:"base"` writes
  legacy base values. An empty value deletes the key (and `MAGI_PROFILE=""`
  restores legacy mode).

### Fixed
- Configuration is loaded as one snapshot per cache miss, and `.env.local`
  writes use a lock, owner-only temporary file, fsync and rename. Symlinked env
  files are written through their real target with the original mode/owner.
- `magi_config` HTTP writes are fail-closed unless `--allow-config-write`;
  embedded servers also default to read-only.
- API key deletion through `value:""` is allowed without accepting the secret
  value; profile URL/key pairs are removed together.
- Profile URL/API-key overrides are now symmetric: defining only one is rejected.
- Broken or unregistered default profiles can be inspected and repaired through
  `magi_config` (`profiles`, `defaultProfileError`, raw registry validation).
- `show` reports field provenance and `profiles` includes non-secret model and
  budget summaries.
- Profile names are case-insensitive and whitespace-normalized at the MCP and
  core boundaries.
- Process-environment shadowing is rejected before attempting a `.env.local`
  write, and startup warns about an unregistered `MAGI_PROFILE`.

## [0.2.0] - 2026-12-08

### Added
- TypeScript core shared by the VS Code extension, the MCP server and CI.
- VS Code extension: four commands, keybindings, editor context menu, status
  bar menu, result history, Markdown output/preview, optional workspace saving.
- MCP server with `stdio` and stateless Streamable HTTP transports.
- Automatic subject compression for large reviews (TypedArray based).
- CI gate script with secret pre-scan, line-count threshold and
  critical-only failure.
- 158 offline tests plus protocol, security, live and compression checks.

### Security
- Veto fails closed: an unavailable or unparseable second seat yields `REJECT`.
- Empty model content is always treated as a failure.
- `baseUrl` must be HTTPS (loopback excepted) and on an allow-list; redirects
  are refused.
- HTTP transport: loopback-only by default, bearer token required for any other
  bind, Host/Origin validation, 2 MB body cap, bounded concurrency.
- Client-facing errors are generic; details are masked in the server log.
- JSON extraction is fail-closed: repaired or extracted output can never be
  reported as `ok`, and unknown severities are treated as `high`.
- Compression keeps risk-carrying comments (`SECURITY`, `TODO`, `FIXME`, …).

### Known limitations
- Reasoning models need a large output budget; a very large subject can still
  exhaust it. Compression reduces, but does not eliminate, this.
- CASPER replies are normalised but occasionally thinner than the other seats.
