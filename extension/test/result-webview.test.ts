import { describe, expect, it } from "vitest";
import { buildResultHtml, markdownToHtml } from "../src/result-webview.js";

describe("markdownToHtml", () => {
  it("renders headings, lists and bold", () => {
    const html = markdownToHtml("# 見出し\n\n- 項目A\n- 項目B\n\n**太字** テキスト");
    expect(html).toContain("<h1>見出し</h1>");
    expect(html).toContain("<ul><li>項目A</li><li>項目B</li></ul>");
    expect(html).toContain("<strong>太字</strong>");
  });

  it("escapes HTML in LLM output before transformation", () => {
    const html = markdownToHtml("<script>alert(1)</script>\n\n**<b>x</b>**");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("renders pipe tables", () => {
    const html = markdownToHtml("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>");
  });

  it("renders fenced code and inline code", () => {
    const html = markdownToHtml("```js\nconst x = \"<i>\";\n```\n\n`code` です");
    expect(html).toContain('<pre><code>const x = &quot;&lt;i&gt;&quot;;</code></pre>');
    expect(html).toContain('<code class="inline">code</code>');
  });

  it("renders blockquotes and keeps http(s) links only", () => {
    const html = markdownToHtml("> 注意\n\n[ok](https://example.com) [bad](javascript:alert(1))");
    expect(html).toContain("<blockquote>注意</blockquote>");
    expect(html).toContain('<a href="https://example.com">ok</a>');
    // Non-http schemes are left as plain text, never turned into links.
    expect(html).not.toContain('<a href="javascript');
    expect(html).not.toContain('href="javascript:');
  });
});

describe("buildResultHtml", () => {
  const state = {
    mode: "plan",
    title: "テスト",
    date: "2026-01-01T00:00:00Z",
    markdown: "# MAGI Plan\n\n本文",
  };

  it("includes the toolbar and the rendered content", () => {
    const html = buildResultHtml(state);
    expect(html).toContain('data-command="save"');
    expect(html).toContain('data-command="copy"');
    expect(html).toContain('data-command="close"');
    expect(html).toContain("<h1>MAGI Plan</h1>");
    expect(html).toContain("本文");
  });

  it("keeps the nonce placeholder for applyNonce", () => {
    const html = buildResultHtml(state).split("GUID_PLACEHOLDER").length;
    expect(html).toBe(3); // CSP + script tag
  });
});
