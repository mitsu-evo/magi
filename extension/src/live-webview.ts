/**
 * HTML for the "MAGI" sidebar webview view (activity bar container).
 *
 * Pure builder: no vscode import. The shell renders once; the extension then
 * pushes `{ type: "state", state }` messages (either from in-process engine
 * callbacks or from polling the MCP server's GET /live) and the script
 * re-renders the run section in place.
 */
import type { LiveRun } from "../../src/core/live.js";

const STATE_ICON: Record<string, string> = {
  running: "🔄",
  done: "✅",
  error: "⚠️",
};

const STYLES = `
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 10px 14px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .actions button {
    font-family: var(--vscode-font-family); font-size: 0.88em;
    padding: 3px 10px; cursor: pointer; border-radius: 3px;
    border: 1px solid var(--vscode-button-border, transparent);
    background: var(--vscode-button-secondaryBackground);
    color: var(--vscode-button-secondaryForeground);
  }
  .actions button.primary {
    background: var(--vscode-button-background); color: var(--vscode-button-foreground);
    font-weight: 600;
  }
  h1 { font-size: 1.05em; margin: 0 0 2px; }
  .empty { opacity: 0.8; margin-top: 10px; }
  .topic { font-size: 0.92em; opacity: 0.9; margin: 2px 0 10px;
           word-break: break-word; white-space: pre-wrap; }
  .meta { font-size: 0.8em; opacity: 0.7; margin-bottom: 8px; }
  .run { margin-bottom: 6px; }
  .unit { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; }
  .unit .name { font-weight: 600; }
  .unit .state { font-size: 0.85em; opacity: 0.85; }
  .unit .model { font-size: 0.8em; opacity: 0.65; margin-left: auto; }
  .verdict { margin-top: 8px; padding: 6px 10px; border-radius: 4px;
             background: var(--vscode-editorWidget-background); }
  .hint { font-size: 0.85em; opacity: 0.75; margin-top: 12px; }
  .finished { color: var(--vscode-testing-iconPassed, #4ec94e); }
`;

export function buildLiveHtml(): string {
  const script = `
    const vscode = acquireVsCodeApi();
    let current = null;
    const ICONS = ${JSON.stringify(STATE_ICON)};

    document.querySelectorAll("button[data-command]").forEach((button) => {
      button.addEventListener("click", () => {
        vscode.postMessage({ command: "run", id: button.dataset.command });
      });
    });

    function render() {
      const container = document.getElementById("run");
      if (!current || current.id === undefined) {
        container.innerHTML = '<p class="empty">審議はまだありません。MAGIメニューから「相談」などを実行すると、ここに進行状況が出ます。</p>';
        return;
      }
      const finished = Boolean(current.finishedAt);
      const units = Object.entries(current.units || {})
        .map(([unit, info]) =>
          '<div class="unit"><span class="name">' + unit + '</span>' +
          '<span class="state">' + (ICONS[info.state] || "") + (info.state === "running" ? "審議中" : info.state === "done" ? "完了" : "失敗") + '</span>' +
          '<span class="model">' + (info.model || "") + '</span></div>')
        .join("");
      const synthesis = current.synthesis
        ? '<div class="unit"><span class="name">統合</span><span class="state">' + (ICONS[current.synthesis] || "") + (current.synthesis === "done" ? "完了" : current.synthesis === "running" ? "統合中" : "失敗") + '</span></div>'
        : "";
      const verdict = current.verdict
        ? '<div class="verdict">判定: <strong>' + current.verdict.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</strong></div>'
        : "";
      container.innerHTML =
        '<div class="run">' +
        '<h1>MAGI ' + current.mode + (finished ? ' <span class="finished">完了</span>' : '') + '</h1>' +
        '<div class="topic"></div>' +
        '<div class="meta">' + current.startedAt.replace("T", " ").slice(0, 19) + '</div>' +
        units + synthesis + verdict +
        (finished
          ? '<p class="hint">結果パネル（ステータスバー MAGI → 履歴 / コマンド実行）で詳細を確認できます。</p>'
          : '<p class="hint">3ユニットが並列で審議中です。完了すると結果パネルが開きます。</p>') +
        '</div>';
      container.querySelector(".topic").textContent = current.topic;
    }

    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data && data.type === "state") {
        current = data.state;
        render();
      }
    });
    vscode.postMessage({ command: "requestState" });
    render();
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
  <div class="actions">
    <button class="primary" data-command="magi.consult">相談</button>
    <button data-command="magi.plan">立案</button>
    <button data-command="magi.review">審査</button>
    <button data-command="magi.veto">否決</button>
    <button data-command="magi.openHistory">履歴</button>
    <button data-command="magi.showOutput">ログ</button>
  </div>
  <div id="run"></div>
  <script nonce="GUID_PLACEHOLDER">${script}</script>
</body>
</html>`;
}
