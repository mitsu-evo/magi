/**
 * Ready-to-paste MCP client configuration snippets.
 *
 * A pure module: no vscode, no network, no server references. The MCP server
 * uses it for the `magi_config snippet` action; the VS Code extension uses it
 * for the copy-to-clipboard command. Both pass in the real server path so the
 * snippets are copy-pasteable as-is.
 */

export type McpTransport = "stdio" | "http";

export type SnippetTarget =
  | "opencode"
  | "claude-desktop"
  | "claude-code"
  | "codex"
  | "http-url";

export interface SnippetOptions {
  transport: McpTransport;
  /** Absolute path to dist/mcp/server.js (stdio snippets need it). */
  serverPath?: string;
  /** HTTP bind host. Default 127.0.0.1. */
  host?: string;
  /** HTTP bind port. Default 8765. */
  port?: number;
}

export const SNIPPET_TARGETS: Array<{ id: SnippetTarget; label: string }> = [
  { id: "opencode", label: "OpenCode (opencode.jsonc → mcp.servers)" },
  { id: "claude-desktop", label: "Claude Desktop (claude_desktop_config.json → mcpServers)" },
  { id: "claude-code", label: "Claude Code (claude mcp add …)" },
  { id: "codex", label: "Codex CLI (~/.codex/config.toml)" },
  { id: "http-url", label: "HTTP URL（そのまま接続するクライアント向け）" },
];

export function httpUrl(options: Pick<SnippetOptions, "host" | "port">): string {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 8765;
  return `http://${host}:${port}/mcp`;
}

function jsonPath(serverPath: string): string {
  // JSON requires doubled backslashes on Windows; JSON.stringify does that.
  return JSON.stringify(serverPath);
}

function mcpRemoteArgs(url: string): string {
  return JSON.stringify(["-y", "mcp-remote", url]).slice(1, -1);
}

/**
 * Returns the snippet for one target. Output is exactly what the user pastes:
 * for object snippets the enclosing braces of the destination file are not
 * included, only the entry (or entries) to insert.
 */
export function mcpSnippet(target: SnippetTarget, options: SnippetOptions): string {
  const transport = options.transport;
  const url = httpUrl(options);
  const pathJson = options.serverPath ? jsonPath(options.serverPath) : '"<repo>/dist/mcp/server.js"';

  if (transport === "http") {
    switch (target) {
      case "opencode":
        return [
          '// opencode.jsonc の "mcp"."servers" 内に貼り付け（OpenCodeは保存後に自動再読込、必要なら /reload）',
          '"magi-http": {',
          `  "type": "remote",`,
          `  "url": ${JSON.stringify(url)}`,
          '}',
        ].join("\n");
      case "claude-desktop":
        return [
          '// claude_desktop_config.json の "mcpServers" 内に貼り付け',
          '"magi": {',
          '  "command": "npx",',
          `  "args": ${mcpRemoteArgs(url)}`,
          '}',
        ].join("\n");
      case "claude-code":
        return `claude mcp add --transport http magi ${url}`;
      case "codex":
        return [
          "// ~/.codex/config.toml に追記",
          "[mcp_servers.magi]",
          'command = "npx"',
          `args = ["-y", "mcp-remote", "${url}"]`,
        ].join("\n");
      case "http-url":
        return url;
    }
  }

  // stdio
  switch (target) {
    case "opencode":
      return [
        '// opencode.jsonc の "mcp"."servers" 内に貼り付け（OpenCodeは保存後に自動再読込、必要なら /reload）',
        '"magi": {',
        '  "type": "local",',
        `  "command": ["node", ${pathJson}, "--transport", "stdio"]`,
        '}',
      ].join("\n");
    case "claude-desktop":
      return [
        '// claude_desktop_config.json の "mcpServers" 内に貼り付け',
        '"magi": {',
        '  "command": "node",',
        `  "args": ${JSON.stringify([options.serverPath ?? "<repo>/dist/mcp/server.js", "--transport", "stdio"])}`,
        '}',
      ].join("\n");
    case "claude-code":
      return `claude mcp add magi -- node ${options.serverPath ?? "<repo>/dist/mcp/server.js"} --transport stdio`;
    case "codex":
      return [
        "// ~/.codex/config.toml に追記",
        "[mcp_servers.magi]",
        'command = "node"',
        `args = ${JSON.stringify([options.serverPath ?? "<repo>/dist/mcp/server.js", "--transport", "stdio"])}`,
      ].join("\n");
    case "http-url":
      return [
        '// stdioモードではクライアントがサーバーを起動するためURLは不要。',
        '// 常駐HTTPに切り替えるには --transport http でサーバーを起動する。',
      ].join("\n");
  }
}
