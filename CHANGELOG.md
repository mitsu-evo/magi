# Changelog

All notable changes to this project are documented here.
This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Extension icon (`magi_icon.png`): MAGI motif with three hexagon panels,
  shown in the Extensions view and Marketplace listing.
- Activity bar icon redrawn as a monochrome three-hexagon triangle.
- MCP server advertises its icon in `initialize` (`serverInfo.icons`, 64x64
  PNG data URI) and a `title`.
- Harness installation guide (VS Code, OpenCode, Claude Code/Desktop, Codex CLI).

### Changed
- `.env.local` resolution is now relative to the repository (or `MAGI_ENV_FILE`),
  so a checkout works from any directory.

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
