/**
 * HTML for the "MAGI" sidebar webview: session tabs, live per-session
 * progress, a bottom input bar and a settings page.
 *
 * Pure builder: no vscode import. The shell is rendered once; the extension
 * then pushes `{ type: "state", state }` messages and the script patches the
 * DOM in place. That keeps focus and typed text intact during a run (a full
 * html reload would clear the input box on every unit update).
 *
 * Secrets: `apiKeySet` is a boolean only. API key values never enter the
 * webview payload — a webview is not a trusted place for credentials.
 */

export interface UiSession {
  sessionId: string;
  mode: string;
  topic: string;
  startedAt: string;
  finishedAt?: string;
  units: Record<string, { state: string; model?: string }>;
  synthesis?: string;
  verdict?: string;
  error?: string;
  /** True when a rendered result is available to open/save. */
  hasResult?: boolean;
  /** Participant count so the header can explain a reduced run. */
  participantCount?: number;
}

export interface UiDefaults {
  mode: string;
  participants: string[];
  /** Per-unit provider reasoning effort (low/high/max…), keyed by unit. */
  reasoning: Record<string, string>;
  /** Per-unit: does the configured endpoint accept reasoning_effort? */
  effortSupported?: Record<string, boolean>;
}

export interface UiSettingsEntry {
  baseUrl: string;
  model: string;
  /** True when a key is configured; the value never leaves the extension host. */
  apiKeySet: boolean;
}

export interface UiSettings {
  melchior: UiSettingsEntry;
  balthasar: UiSettingsEntry;
  casper: UiSettingsEntry;
}

export interface LiveViewState {
  sessions: UiSession[];
  activeId: string | null;
  defaults: UiDefaults;
  settings: UiSettings;
  /**
   * Increments each time the extension accepts a submit. The webview uses the
   * change to release its send-button lock (a lock that never clears would
   * let the user send exactly one deliberation per session).
   */
  acceptedSeq?: number;
}

const STYLES = `
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
         padding: 0; margin: 0; display: flex; flex-direction: column;
         height: 100vh; overflow: hidden; }

  .tabs { display: flex; align-items: stretch; gap: 2px; padding: 6px 6px 0;
          border-bottom: 1px solid var(--vscode-panel-border); overflow-x: auto;
          flex: 0 0 auto; scrollbar-width: thin; }
  .tab { display: flex; align-items: center; gap: 5px; padding: 4px 8px;
         font-size: 0.85em; cursor: pointer; border-radius: 4px 4px 0 0;
         background: transparent; border: 1px solid transparent; border-bottom: none;
         white-space: nowrap; max-width: 160px; }
  .tab .label { overflow: hidden; text-overflow: ellipsis; }
  .tab.active { background: var(--vscode-tab-activeBackground, rgba(128,128,128,0.15));
                border-color: var(--vscode-panel-border); }
  .tab .close { opacity: 0.6; padding: 0 2px; border-radius: 2px; }
  .tab .close:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
  .tab.add { color: var(--vscode-textLink-foreground); font-weight: 600; }
  .tab.settings { margin-left: auto; }

  .content { flex: 1 1 auto; overflow-y: auto; padding: 10px 14px; }
  .topic { font-size: 0.9em; opacity: 0.9; margin: 0 0 8px; white-space: pre-wrap;
           word-break: break-word; }
  .meta { font-size: 0.78em; opacity: 0.65; margin-bottom: 8px; }
  .unit { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; font-size: 0.9em; }
  .unit .name { font-weight: 600; min-width: 6.5em; }
  .unit .model { font-size: 0.85em; opacity: 0.6; margin-left: auto;
                 overflow: hidden; text-overflow: ellipsis; }
  .verdict { margin: 8px 0; padding: 6px 10px; border-radius: 4px;
             background: var(--vscode-editorWidget-background); }
  .err { margin: 8px 0; padding: 6px 10px; border-radius: 4px;
         background: var(--vscode-inputValidation-errorBackground);
         border: 1px solid var(--vscode-inputValidation-errorBorder); font-size: 0.9em; }
  .empty { opacity: 0.75; margin-top: 14px; font-size: 0.92em; line-height: 1.5; }
  .actions { margin-top: 10px; display: flex; gap: 6px; }
  kbd { background: var(--vscode-textCodeBlock-background); padding: 1px 5px;
        border-radius: 3px; font-size: 0.9em; }

  .settings h2 { font-size: 1em; margin: 0 0 4px; }
  .settings .hint { font-size: 0.85em; opacity: 0.75; margin: 0 0 14px; }
  .field { margin-bottom: 12px; }
  .field label { display: block; font-size: 0.85em; opacity: 0.85; margin-bottom: 3px; }
  .field input { width: 100%; font-family: var(--vscode-font-family); font-size: 0.9em;
    padding: 4px 7px; border-radius: 3px;
    background: var(--vscode-input-background); color: var(--vscode-input-foreground);
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); }
  .field .keyrow { display: flex; gap: 6px; align-items: stretch; }
  .field .keyrow input { flex: 1 1 auto; }
  .clear-key { font-family: var(--vscode-font-family); font-size: 0.82em; padding: 3px 8px;
    cursor: pointer; border-radius: 3px; background: transparent; color: var(--vscode-foreground);
    border: 1px solid var(--vscode-panel-border); white-space: nowrap; }
  .clear-key:hover { background: var(--vscode-toolbar-hoverBackground); }
  .keysrc { font-size: 0.78em; opacity: 0.7; margin-top: 3px; }
  .save { margin-top: 6px; font-family: var(--vscode-font-family); font-size: 0.9em;
          padding: 4px 14px; cursor: pointer; border-radius: 3px;
          border: 1px solid var(--vscode-button-border, transparent);
          background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .note { font-size: 0.82em; opacity: 0.7; margin-top: 10px; line-height: 1.45; }

  .bar { flex: 0 0 auto; border-top: 1px solid var(--vscode-panel-border);
         padding: 4px 7px 6px; background: var(--vscode-sideBar-background); }
  .bar .newrow { display: flex; justify-content: flex-end; margin-bottom: 3px; }
  .bar .newbtn { font-family: var(--vscode-font-family); font-size: 0.78em;
                 padding: 1px 8px; cursor: pointer; border-radius: 3px;
                 border: 1px solid var(--vscode-panel-border); background: transparent;
                 color: var(--vscode-foreground); line-height: 1.5; }
  .bar .newbtn:hover { background: var(--vscode-toolbar-hoverBackground); }
  .bar textarea { width: 100%; resize: vertical; min-height: 38px; height: 38px; max-height: 160px;
                  font-family: var(--vscode-font-family); font-size: 0.84em; line-height: 1.35;
                  padding: 4px 6px; border-radius: 3px; overflow-y: auto;
                  background: var(--vscode-input-background); color: var(--vscode-input-foreground);
                  border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); }
  .bar .selects { display: flex; gap: 4px; margin-top: 3px; align-items: center; }
  .bar .selects select {
    font-family: var(--vscode-font-family); font-size: 0.78em; padding: 1px 3px;
    height: 22px; border-radius: 3px; background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
  }
  .bar .selects .units { flex: 1 1 auto; max-width: 55%; height: 22px; }
  .bar .efforts { display: flex; gap: 4px; margin-top: 3px; align-items: center; }
  .bar .effort { display: flex; align-items: center; gap: 3px; flex: 1 1 0; min-width: 0; }
  .bar .effort span { font-size: 0.72em; opacity: 0.75; flex: 0 0 auto; }
  .bar .effort select {
    flex: 1 1 auto; min-width: 0; font-family: var(--vscode-font-family); font-size: 0.78em;
    padding: 1px 2px; height: 22px; border-radius: 3px;
    background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
  }
  .bar .effort select:disabled { opacity: 0.45; }
  .bar .effort.unsupported span { text-decoration: line-through; opacity: 0.45; }
  .bar .footer { display: flex; gap: 4px; margin-top: 4px; align-items: center; }
  .bar .footer .spacer { flex: 1 1 auto; }
  .iconbtn { font-family: var(--vscode-font-family); font-size: 0.78em;
             padding: 1px 8px; cursor: pointer; border-radius: 3px; line-height: 1.5;
             border: 1px solid var(--vscode-panel-border); background: transparent;
             color: var(--vscode-foreground); }
  .iconbtn:hover { background: var(--vscode-toolbar-hoverBackground); }
  .send { font-family: var(--vscode-font-family); font-size: 0.82em; font-weight: 600;
          padding: 3px 14px; cursor: pointer; border-radius: 3px; line-height: 1.5;
          border: 1px solid var(--vscode-button-border, transparent);
          background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .send:disabled { opacity: 0.5; cursor: default; }
`;

/** Script: receives state via postMessage and patches the DOM in place. */
const SCRIPT = `
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const MODE_LABEL = { consult: "相談", plan: "立案", review: "審査", veto: "否決" };
  const UNIT_LABEL = { MELCHIOR: "メルキオール", BALTHASAR: "バルタザール", CASPER: "カスパー" };
  const ICONS = { running: "🔄", done: "✅", error: "⚠️", skipped: "—" };
  const UNIT_WORDS = { running: "審議中", done: "完了", error: "失敗", skipped: "不参加" };
  let S = null;
  let settingsBuilt = false;
  let submitPending = false;
  let acceptedSeqSeen = null;

  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // ---- tabs ----
  function renderTabs() {
    const bar = $("tabs");
    bar.innerHTML = "";
    for (const session of S.sessions || []) {
      const tab = document.createElement("div");
      const finished = Boolean(session.finishedAt);
      const running = !finished && session.units &&
        Object.values(session.units).some((u) => u.state === "running");
      tab.className = "tab" + (session.sessionId === S.activeId ? " active" : "");
      tab.innerHTML = '<span>' + (running ? "🔄" : finished ? "" : "·") + '</span>' +
        '<span class="label"></span><span class="close" title="閉じる">✕</span>';
      tab.querySelector(".label").textContent =
        (MODE_LABEL[session.mode] || session.mode) + " " + String(session.topic || "").slice(0, 14);
      tab.addEventListener("click", (e) => {
        if (e.target.classList && e.target.classList.contains("close")) {
          e.stopPropagation();
          vscode.postMessage({ command: "closeSession", sessionId: session.sessionId });
        } else {
          vscode.postMessage({ command: "activate", sessionId: session.sessionId });
        }
      });
      bar.appendChild(tab);
    }
    const add = document.createElement("div");
    add.className = "tab add";
    add.textContent = "＋";
    add.title = "新規セッション";
    add.addEventListener("click", () => vscode.postMessage({ command: "newSession" }));
    bar.appendChild(add);

    const gear = document.createElement("div");
    gear.className = "tab settings";
    gear.textContent = "⚙";
    gear.title = "設定（モデル・URL・APIキー）";
    gear.addEventListener("click", () => vscode.postMessage({ command: "openSettings" }));
    bar.appendChild(gear);
  }

  // ---- content ----
  function renderContent() {
    const content = $("content");
    const settingsBox = $("settings");
    if (S.activeId === "__settings__") {
      content.style.display = "none";
      settingsBox.style.display = "block";
      renderSettings();
      return;
    }
    content.style.display = "block";
    settingsBox.style.display = "none";

    const session = (S.sessions || []).find((s) => s.sessionId === S.activeId);
    if (!session) {
      content.innerHTML = '<p class="empty">右下の入力欄に議題を書いて <strong>送信</strong> すると審議が始まります。<br>' +
        'タブで並列セッションを切り替えられます。モードは 相談 / 立案 / 審査 / 否決。</p>';
      return;
    }
    const finished = Boolean(session.finishedAt);
    let html = '<div class="topic" id="topic"></div>' +
      '<div class="meta">' + esc(MODE_LABEL[session.mode] || session.mode) + ' ・ ' +
      esc(String(session.startedAt || "").replace("T", " ").slice(0, 19)) +
      (finished ? " ・ 完了" : " ・ 実行中") +
      (session.participantCount && session.participantCount < 3
        ? ' ・ ' + session.participantCount + '/3席'
        : "") +
      '</div>';

    for (const [unit, info] of Object.entries(session.units || {})) {
      html += '<div class="unit"><span class="name">' + esc(UNIT_LABEL[unit] || unit) + '</span>' +
        '<span>' + (ICONS[info.state] || "") + ' ' + (UNIT_WORDS[info.state] || info.state) + '</span>' +
        '<span class="model">' + esc(info.model || "") + '</span></div>';
    }
    if (session.synthesis) {
      html += '<div class="unit"><span class="name">統合</span><span>' +
        (ICONS[session.synthesis] || "") + ' ' +
        (session.synthesis === "running" ? "統合中" : session.synthesis === "done" ? "完了" : "失敗") +
        '</span></div>';
    }
    if (session.verdict) {
      html += '<div class="verdict">判定: <strong>' + esc(session.verdict) + '</strong></div>';
    }
    if (session.error) {
      html += '<div class="err">' + esc(session.error) + '</div>';
    }
    html += '<div class="actions">' +
      (session.hasResult
        ? '<button class="iconbtn" id="open-result">結果を開く</button>'
        : '<button class="iconbtn" id="open-result" disabled>結果を開く</button>') +
      '</div>';
    content.innerHTML = html;
    const topicEl = $("topic");
    if (topicEl) topicEl.textContent = session.topic;
    const openBtn = $("open-result");
    if (openBtn) {
      openBtn.addEventListener("click", () =>
        vscode.postMessage({ command: "openResult", sessionId: session.sessionId }));
    }
  }

  // ---- settings ----
  function renderSettings() {
    const box = $("settings");
    if (!settingsBuilt) {
      settingsBuilt = true;
      const units = [["melchior", "メルキオール (MELCHIOR)"],
                     ["balthasar", "バルタザール (BALTHASAR)"],
                     ["casper", "カスパー (CASPER)"]];
      let html = '<div class="settings"><h2>設定</h2>' +
        '<p class="hint">各AIの接続先・モデル・APIキーを設定します。</p>';
      for (const pair of units) {
        const key = pair[0];
        const label = pair[1];
        html += '<div class="field"><label>' + esc(label) + ' — モデル</label>' +
          '<input id="' + key + '-model" type="text" /></div>' +
          '<div class="field"><label>' + esc(label) + ' — URL</label>' +
          '<input id="' + key + '-url" type="text" /></div>' +
          '<div class="field"><label>' + esc(label) + ' — APIキー</label>' +
          '<div class="keyrow"><input id="' + key + '-key" type="password" autocomplete="off" />' +
          '<button class="clear-key" data-unit="' + key + '" title="settings.json に保存したAPIキーを削除">削除</button></div>' +
          '<div class="keysrc" id="' + key + '-src"></div></div>';
      }
      html += '<button class="save" id="save-settings">保存</button>' +
        '<p class="note">APIキー欄を空のまま保存しても保存値は変わりません（変更するときだけ入力）。「削除」は settings.json の値を消します。<br>' +
        '<strong>注意:</strong> settings.json の保存値は Settings Sync の対象になり得ます。端末外に同期したくない場合は ' +
        '<kbd>MAGI: APIキーを設定</kbd>（SecretStorage）を使ってください。</p></div>';
      box.innerHTML = html;
      box.querySelectorAll("button.clear-key").forEach((button) => {
        button.addEventListener("click", () => {
          const unit = button.getAttribute("data-unit");
          vscode.postMessage({ command: "clearApiKey", unit: unit });
        });
      });
      $("save-settings").addEventListener("click", () => {
        const entries = {};
        for (const key of ["melchior", "balthasar", "casper"]) {
          const modelEl = $(key + "-model");
          const urlEl = $(key + "-url");
          const keyEl = $(key + "-key");
          entries[key] = {
            model: modelEl ? modelEl.value.trim() : "",
            baseUrl: urlEl ? urlEl.value.trim() : "",
            apiKey: keyEl ? keyEl.value.trim() : "",
          };
        }
        vscode.postMessage({ command: "saveSettings", entries: entries });
      });
    }
    for (const key of ["melchior", "balthasar", "casper"]) {
      const data = (S.settings && S.settings[key]) || { model: "", baseUrl: "", apiKeySet: false };
      const modelEl = $(key + "-model");
      const urlEl = $(key + "-url");
      const keyEl = $(key + "-key");
      if (modelEl && document.activeElement !== modelEl) modelEl.value = data.model || "";
      if (urlEl && document.activeElement !== urlEl) urlEl.value = data.baseUrl || "";
      if (keyEl) {
        // Never receive the secret: only its presence.
        keyEl.value = "";
        keyEl.placeholder = data.apiKeySet ? "設定済み（変更する場合のみ入力）" : "（未設定）";
      }
      const srcEl = $(key + "-src");
      if (srcEl) {
        srcEl.textContent = data.apiKeySet
          ? "設定済み（SecretStorage → .env.local → settings.json の順で使用）"
          : "未設定";
      }
    }
  }

  // ---- input bar ----
  function send() {
    const input = $("input");
    const text = (input.value || "").trim();
    if (!text || submitPending) return;
    const unitsEl = $("units");
    const participants = Array.from(unitsEl.selectedOptions).map((o) => o.value);
    const effort = {};
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("effort-" + key);
      if (el) effort[key.toUpperCase()] = el.value;
    }
    submitPending = true;
    $("send").disabled = true;
    vscode.postMessage({
      command: "submit",
      topic: text,
      mode: $("mode").value,
      participants: participants,
      efforts: effort,
    });
    input.value = "";
  }

  function initBar() {
    $("new-session").addEventListener("click", () => vscode.postMessage({ command: "newSession" }));
    $("mode").addEventListener("change", () => vscode.postMessage({ command: "defaults", mode: $("mode").value }));
    $("units").addEventListener("change", () => {
      const selected = Array.from($("units").selectedOptions).map((o) => o.value);
      if (selected.length > 0) {
        vscode.postMessage({ command: "defaults", participants: selected });
      }
    });
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("effort-" + key);
      if (el) {
        el.addEventListener("change", () => {
          const efforts = {};
          for (const other of ["melchior", "balthasar", "casper"]) {
            const sel = $("effort-" + other);
            if (sel) efforts[other.toUpperCase()] = sel.value;
          }
          vscode.postMessage({ command: "defaults", efforts: efforts });
        });
      }
    }
    $("history").addEventListener("click", () => vscode.postMessage({ command: "run", id: "magi.openHistory" }));
    $("log").addEventListener("click", () => vscode.postMessage({ command: "run", id: "magi.showOutput" }));
    $("send").addEventListener("click", send);
    $("input").addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); send(); }
    });
  }

  function applyState(next) {
    const lastName = S && S.activeId;
    S = next;
    renderTabs();
    renderContent();
    if (!S) return;
    if (lastName !== S.activeId && S.activeId !== "__settings__") {
      // Leaving settings: nothing special to restore.
    }
    const selected = new Set(S.defaults.participants || []);
    const unitsEl = $("units");
    if (unitsEl && document.activeElement !== unitsEl) {
      Array.from(unitsEl.options).forEach((o) => { o.selected = selected.has(o.value); });
    }
    if ($("mode") && document.activeElement !== $("mode")) $("mode").value = S.defaults.mode;
    const efforts = S.defaults.reasoning || {};
    const supported = S.defaults.effortSupported || {};
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("effort-" + key);
      if (!el) continue;
      const isSupported = supported[key.toUpperCase()] !== false;
      el.disabled = !isSupported;
      el.parentElement.classList.toggle("unsupported", !isSupported);
      el.title = isSupported
        ? "推論強度（reasoning_effort）"
        : "この接続先は推論強度に対応していません（値は送信されません）";
      if (document.activeElement !== el) {
        el.value = isSupported ? (efforts[key.toUpperCase()] || "default") : "default";
      }
    }
    // Release the send lock once the extension accepted the submission.
    if (typeof next.acceptedSeq === "number" && next.acceptedSeq !== acceptedSeqSeen) {
      acceptedSeqSeen = next.acceptedSeq;
      submitPending = false;
      const sendBtn = $("send");
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (data && data.type === "state") {
      applyState(data.state);
    }
  });

  initBar();
  vscode.postMessage({ command: "ready" });
`;

export function buildLiveHtml(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-GUID_PLACEHOLDER';">
  <style>${STYLES}</style>
</head>
<body>
  <div class="tabs" id="tabs"></div>
  <div class="content" id="content"></div>
  <div class="content settings" id="settings" style="display:none"></div>

  <div class="bar">
    <div class="newrow">
      <button class="newbtn" id="new-session">＋ 新規セッション</button>
    </div>
    <textarea id="input" rows="2" placeholder="議題・コード・diff を入力（Ctrl+Enter で送信）"></textarea>
    <div class="selects">
      <select id="mode" title="モード">
        <option value="consult">相談</option>
        <option value="plan">立案</option>
        <option value="review">審査</option>
        <option value="veto">否決</option>
      </select>
      <select id="units" class="units" multiple title="参加AI（複数選択可）">
        <option value="MELCHIOR">メルキオール</option>
        <option value="BALTHASAR">バルタザール</option>
        <option value="CASPER">カスパー</option>
      </select>
    </div>
    <div class="efforts">
      <label class="effort" title="メルキオールの推論強度（モデル固有の reasoning_effort）">
        <span>M</span>
        <select id="effort-melchior">
          <option value="default">既定</option>
          <option value="minimal">Minimal</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="max">Max</option>
        </select>
      </label>
      <label class="effort" title="バルタザールの推論強度（モデル固有の reasoning_effort）">
        <span>B</span>
        <select id="effort-balthasar">
          <option value="default">既定</option>
          <option value="minimal">Minimal</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="max">Max</option>
        </select>
      </label>
      <label class="effort" title="カスパーの推論強度（モデル固有の reasoning_effort）">
        <span>C</span>
        <select id="effort-casper">
          <option value="default">既定</option>
          <option value="minimal">Minimal</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="max">Max</option>
        </select>
      </label>
    </div>
    <div class="footer">
      <button class="iconbtn" id="history" title="履歴">履歴</button>
      <button class="iconbtn" id="log" title="ログ">ログ</button>
      <span class="spacer"></span>
      <button class="send" id="send">送信 ▶</button>
    </div>
  </div>

  <script nonce="GUID_PLACEHOLDER">${SCRIPT}</script>
</body>
</html>`;
}
