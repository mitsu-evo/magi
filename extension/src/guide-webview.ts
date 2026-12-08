/**
 * HTML for the "MAGI: MCP導入ガイド" webview panel.
 *
 * Pure builder: no vscode import, so the layout can be unit-tested. The panel
 * itself wires the buttons to postMessage calls handled by the extension.
 */

export interface GuideSnippet {
  id: string;
  label: string;
  code: string;
}

export interface GuideState {
  transport: "stdio" | "http";
  snippets: GuideSnippet[];
  /** HTTP URL shown when the transport is http; informational only. */
  httpUrl?: string;
  /** Server start/stop commands, shown as a footer hint. */
  serverCommand?: string;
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

const STYLES = `
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 16px 20px; max-width: 860px; margin: 0 auto; }
  h1 { font-size: 1.25em; margin: 0 0 4px; }
  h2 { font-size: 1.05em; margin: 20px 0 6px; }
  .sub { opacity: 0.85; margin: 0 0 14px; }
  .toggle { margin: 12px 0 4px; }
  .toggle button, .copy {
    font-family: var(--vscode-font-family); font-size: 0.9em;
    padding: 4px 12px; cursor: pointer; border-radius: 3px;
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .toggle button.active {
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    font-weight: 600;
  }
  .hint { font-size: 0.9em; opacity: 0.8; margin: 6px 0 0; }
  section { margin-top: 18px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .row h2 { margin: 0; }
  pre {
    background: var(--vscode-editor-background); color: var(--vscode-editor-foreground);
    border: 1px solid var(--vscode-panel-border); border-radius: 4px;
    padding: 10px 12px; overflow-x: auto; font-size: 0.92em; margin: 8px 0 0;
  }
  .footer { margin-top: 22px; font-size: 0.9em; opacity: 0.85; }
  code.inline { background: var(--vscode-text-code-block-background); padding: 1px 5px; border-radius: 3px; }
`;

export function buildGuideHtml(state: GuideState): string {
  const codes = state.snippets.map((snippet) => snippet.code);
  const sections = state.snippets
    .map(
      (snippet, index) => `
  <section>
    <div class="row">
      <h2>${escapeHtml(snippet.label)}</h2>
      <button class="copy" data-index="${index}">コピー</button>
    </div>
    <pre><code>${escapeHtml(snippet.code)}</code></pre>
  </section>`,
    )
    .join("\n");

  const script = `
    const vscode = acquireVsCodeApi();
    const CODES = ${scriptSafe(JSON.stringify(codes))};
    document.querySelectorAll("button.copy").forEach((button) => {
      button.addEventListener("click", () => {
        vscode.postMessage({ command: "copy", text: CODES[Number(button.dataset.index)] });
      });
    });
    document.querySelectorAll("button[data-transport]").forEach((button) => {
      button.addEventListener("click", () => {
        vscode.postMessage({ command: "setTransport", transport: button.dataset.transport });
      });
    });
  `;

  const transport = state.transport;
  const httpUrlText = state.httpUrl ? escapeHtml(state.httpUrl) : "";

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-GUID_PLACEHOLDER';">
  <style>${STYLES}</style>
</head>
<body>
  <h1>MAGI — MCP導入ガイド</h1>
  <p class="sub">ハーネスの設定ファイルに貼り付ける設定を、現在のトランスポートに合わせて生成します。</p>

  <div class="toggle">
    <span>トランスポート:</span>
    <button data-transport="stdio" class="${transport === "stdio" ? "active" : ""}">stdio</button>
    <button data-transport="http" class="${transport === "http" ? "active" : ""}">http</button>
    <span class="hint">stdio = クライアントが起動時に自動spawn（常駐しない）／ http = 常駐して複数クライアントから接続</span>
  </div>
  ${
    transport === "http"
      ? `<p class="hint">接続先: <code class="inline">${httpUrlText}</code> — 先にサーバーを起動してください。</p>`
      : ""
  }

  ${sections}

  <div class="footer">
    <p><strong>HTTPモードの起動／停止:</strong> ステータスバーの <code class="inline">📢 MAGI</code> メニュー、または
    <code class="inline">${escapeHtml(state.serverCommand ?? "node dist/mcp/server.js --transport http --port 8765")}</code></p>
    <p><strong>非ループバックで公開する場合:</strong> 環境変数 <code class="inline">MAGI_MCP_TOKEN</code> が必須です（未設定なら起動を拒否します）。</p>
    <p><strong>APIキー:</strong> <code class="inline">.env.local</code> に記載するか、VS Code拡張の SecretStorage を使用してください（この画面では扱いません）。</p>
  </div>

  <script nonce="GUID_PLACEHOLDER">${script}</script>
</body>
</html>`;
}

/**
 * Replaces the placeholder nonce with a freshly generated one. Kept separate
 * so tests can assert the CSP without generating random values.
 */
export function applyNonce(html: string, nonce: string): string {
  return html.split("GUID_PLACEHOLDER").join(nonce);
}
