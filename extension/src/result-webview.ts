/**
 * HTML for the "MAGI: 審議結果" webview panel.
 *
 * Pure builder: no vscode import, so the layout can be unit-tested. The panel
 * wires the toolbar buttons to postMessage calls handled by the extension.
 * The deliberation markdown is escaped before any tag transformation, so LLM
 * output cannot inject HTML.
 */

export interface ResultState {
  mode: string;
  title: string;
  date: string;
  markdown: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Escapes a string for safe embedding inside a <script> JSON literal. */
function scriptSafe(text: string): string {
  return JSON.stringify(text).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/** Inline markdown (bold, inline code, links) on top of pre-escaped text. */
function inline(text: string): string {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code class="inline">$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Links: only http(s) URLs to keep the CSP meaningful.
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

/**
 * Small line-based markdown renderer covering what the MAGI renderers and LLM
 * unit outputs emit: headings, hr, bullet lists, blockquotes, pipe tables,
 * fenced code and paragraphs. Unknown constructs fall back to plain text.
 */
export function markdownToHtml(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;

  const flushParagraph = (buffer: string[]): void => {
    if (buffer.length > 0) {
      out.push(`<p>${buffer.map(inline).join("<br>")}</p>`);
      buffer.length = 0;
    }
  };

  const paragraph: string[] = [];

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block.
    if (/^```/.test(line)) {
      flushParagraph(paragraph);
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) {
        body.push(lines[i]!);
        i++;
      }
      i++; // closing fence (or EOF)
      out.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }

    // Pipe table: header row followed by a separator row.
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      flushParagraph(paragraph);
      const cells = (row: string): string[] =>
        row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
      const headers = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) {
        rows.push(cells(lines[i]!));
        i++;
      }
      const th = headers.map((h) => `<th>${inline(h)}</th>`).join("");
      const trs = rows
        .map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }

    // Heading.
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph(paragraph);
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule (but not the table separator, handled above).
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flushParagraph(paragraph);
      out.push("<hr>");
      i++;
      continue;
    }

    // Blockquote.
    if (/^\s*>\s?/.test(line)) {
      flushParagraph(paragraph);
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quote.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${quote.map(inline).join("<br>")}</blockquote>`);
      continue;
    }

    // Bullet list (one nesting level via indentation).
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph(paragraph);
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      out.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    // Blank line closes the paragraph.
    if (/^\s*$/.test(line)) {
      flushParagraph(paragraph);
      i++;
      continue;
    }

    paragraph.push(line);
    i++;
  }
  flushParagraph(paragraph);
  return out.join("\n");
}

const STYLES = `
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 14px 20px 24px; max-width: 880px; margin: 0 auto; }
  .toolbar {
    position: sticky; top: 0; display: flex; gap: 8px; align-items: center;
    padding: 8px 0; background: var(--vscode-editor-background);
    border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 10px; z-index: 1;
  }
  .toolbar button {
    font-family: var(--vscode-font-family); font-size: 0.9em;
    padding: 3px 12px; cursor: pointer; border-radius: 3px;
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .toolbar button.primary {
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
  }
  .toolbar .meta { margin-left: auto; font-size: 0.85em; opacity: 0.75; }
  h1 { font-size: 1.3em; } h2 { font-size: 1.15em; margin: 18px 0 6px; }
  h3 { font-size: 1.0em; margin: 14px 0 4px; }
  blockquote { border-left: 3px solid var(--vscode-panel-border); margin: 6px 0;
               padding: 2px 12px; opacity: 0.95; }
  pre { background: var(--vscode-text-code-block-background); border: 1px solid var(--vscode-panel-border);
        border-radius: 4px; padding: 10px 12px; overflow-x: auto; font-size: 0.92em; }
  code.inline { background: var(--vscode-text-code-block-background); padding: 1px 5px; border-radius: 3px; }
  table { border-collapse: collapse; margin: 8px 0; width: 100%; font-size: 0.94em; }
  th, td { border: 1px solid var(--vscode-panel-border); padding: 5px 9px; text-align: left;
           vertical-align: top; }
  th { background: var(--vscode-editorWidget-background); }
  ul { margin: 4px 0; padding-left: 22px; }
  a { color: var(--vscode-textLink-foreground); }
  .toast { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
           padding: 6px 14px; border-radius: 3px; display: none;
           background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
`;

export function buildResultHtml(state: ResultState): string {
  const script = `
    const vscode = acquireVsCodeApi();
    const MARKDOWN = ${scriptSafe(state.markdown)};
    document.querySelectorAll(".toolbar button").forEach((button) => {
      button.addEventListener("click", () => {
        vscode.postMessage({ command: button.dataset.command });
      });
    });
    document.querySelectorAll("a[href]").forEach((a) => {
      a.addEventListener("click", (event) => {
        event.preventDefault();
        vscode.postMessage({ command: "openLink", url: a.href });
      });
    });
    window.addEventListener("message", (event) => {
      const toast = document.getElementById("toast");
      if (toast && event.data && event.data.toast) {
        toast.textContent = event.data.toast;
        toast.style.display = "block";
        setTimeout(() => { toast.style.display = "none"; }, 1800);
      }
    });
  `;

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-GUID_PLACEHOLDER';">
  <style>${STYLES}</style>
</head>
<body>
  <div class="toolbar">
    <button class="primary" data-command="save">Markdownを保存</button>
    <button data-command="copy">コピー</button>
    <button data-command="close">閉じる</button>
    <span class="meta">${escapeHtml(state.mode)} — ${escapeHtml(state.date)}</span>
  </div>
  <div class="content">${markdownToHtml(state.markdown)}</div>
  <div id="toast" class="toast"></div>
  <script nonce="GUID_PLACEHOLDER">${script}</script>
</body>
</html>`;
}
