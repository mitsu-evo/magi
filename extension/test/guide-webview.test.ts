import { describe, expect, it } from "vitest";
import { applyNonce, buildGuideHtml } from "../src/guide-webview.js";
import { mcpSnippet } from "../../src/core/snippets.js";

const snippets = [
  {
    id: "opencode",
    label: "OpenCode (opencode.jsonc → mcp.servers)",
    code: mcpSnippet("opencode", { transport: "stdio", serverPath: "C:\\repo\\dist\\mcp\\server.js" }),
  },
  {
    id: "claude-desktop",
    label: "Claude Desktop",
    code: mcpSnippet("claude-desktop", { transport: "http", host: "127.0.0.1", port: 8765 }),
  },
];

describe("buildGuideHtml", () => {
  const html = buildGuideHtml({
    transport: "stdio",
    snippets,
    httpUrl: "http://127.0.0.1:8765/mcp",
    serverCommand: "node server.js --transport http",
  });

  it("renders every snippet label and copy button", () => {
    expect(html).toContain("OpenCode (opencode.jsonc → mcp.servers)");
    expect((html.match(/class="copy"/g) ?? []).length).toBe(snippets.length);
  });

  it("embeds the snippet code HTML-escaped", () => {
    expect(html).toContain("&quot;type&quot;: &quot;local&quot;");
    expect(html).not.toContain('<script src');
  });

  it("highlights the active transport and wires toggle buttons", () => {
    expect(html).toContain('data-transport="stdio" class="active"');
    expect(html).toContain('data-transport="http"');
    expect(html).toContain("setTransport");
  });

  it("shows the http URL and server command hints", () => {
    expect(html).toContain("http://127.0.0.1:8765/mcp");
    expect(html).toContain("node server.js --transport http");
  });

  it("keeps secrets out: no key material is embedded", () => {
    expect(html.toLowerCase()).not.toContain("apikey=");
  });

  it("applyNonce replaces every placeholder", () => {
    const withNonce = applyNonce(html, "abc123");
    expect(withNonce).not.toContain("GUID_PLACEHOLDER");
    expect((withNonce.match(/abc123/g) ?? []).length).toBe(2);
  });

  it("escapes closing script tags inside embedded JSON", () => {
    const hostile = buildGuideHtml({
      transport: "stdio",
      snippets: [{ id: "x", label: "x", code: '},{"</script><script>alert(1)</script>' }],
    });
    expect(hostile).not.toContain('</script><script>alert(1)');
  });
});
