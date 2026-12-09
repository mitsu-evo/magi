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
  /** Named profile used for this run; empty/undefined means the base config. */
  profile?: string;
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
  /** Selected named profile; an empty string means the legacy/base config. */
  profile: string;
  /** Profiles registered in MAGI_PROFILES. */
  profiles: string[];
  participants: string[];
  /** Per-unit provider reasoning effort (low/high/max…), keyed by unit. */
  reasoning: Record<string, string>;
  /** Per-unit: does the configured endpoint accept reasoning_effort? */
  effortSupported?: Record<string, boolean>;
  /** Per-unit model ids fetched from each endpoint's GET /models. */
  models?: Record<string, string[]>;
  /** Per-unit currently selected model id. */
  modelIds?: Record<string, string>;
  /** Per-unit model id from settings (always offered as "(設定値)"). */
  configuredModels?: Record<string, string>;
  /** Per-unit reason the model list could not be loaded, if any. */
  modelErrors?: Record<string, string>;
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
  .field .modelrow { display: flex; flex-direction: column; gap: 4px; }
  .field .modelrow select { width: 100%; font-family: var(--vscode-font-family); font-size: 0.9em;
    padding: 4px 7px; border-radius: 3px;
    background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border)); }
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
  .bar .unitrow { display: flex; gap: 4px; margin-top: 3px; align-items: center; }
  .bar .unitcell { display: flex; align-items: center; gap: 2px; flex: 1 1 0; min-width: 0; }
  .bar .unitcell span { font-size: 0.72em; opacity: 0.75; flex: 0 0 auto; }
  .bar .unitcell select {
    flex: 1 1 auto; min-width: 0; font-family: var(--vscode-font-family); font-size: 0.74em;
    padding: 1px 2px; height: 22px; border-radius: 3px;
    background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
    border: 1px solid var(--vscode-dropdown-border, var(--vscode-panel-border));
  }
  .bar .effort-toggle {
    flex: 0 0 auto; font-size: 0.62em; line-height: 1; padding: 2px 3px; cursor: pointer;
    background: transparent; color: var(--vscode-foreground); border: none; border-radius: 2px;
    opacity: 0.7;
  }
  .bar .effort-toggle:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
  .bar .effort-toggle.open { opacity: 1; }
  .bar .effortrow { display: flex; gap: 4px; margin-top: 3px; align-items: center; }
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
  .bar .notice { font-size: 0.78em; margin-top: 3px; color: var(--vscode-errorForeground); }
  .bar .footer .spacer { flex: 1 1 auto; }
  .iconbtn { font-family: var(--vscode-font-family); font-size: 0.78em;
             padding: 1px 8px; cursor: pointer; border-radius: 3px; line-height: 1.5;
             border: 1px solid var(--vscode-panel-border); background-color: transparent;
             color: var(--vscode-foreground); }
  /* The mode picker must look like the neighbouring buttons, not like a native
     gray dropdown: transparent background, foreground text, drawn caret. */
  select.iconbtn {
    appearance: none;
    -webkit-appearance: none;
    background-color: transparent;
    background-image:
      linear-gradient(45deg, transparent 50%, currentColor 50%),
      linear-gradient(135deg, currentColor 50%, transparent 50%);
    background-position: calc(100% - 11px) 55%, calc(100% - 7px) 55%;
    background-size: 4px 4px, 4px 4px;
    background-repeat: no-repeat;
    color: var(--vscode-foreground);
    padding-right: 18px;
  }
  select.iconbtn option {
    background: var(--vscode-dropdown-background);
    color: var(--vscode-dropdown-foreground);
  }
  #profile { max-width: 148px; }
  .iconbtn:hover { background-color: var(--vscode-toolbar-hoverBackground); }
  select.iconbtn:hover { background-color: var(--vscode-toolbar-hoverBackground); }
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
  let effortOpen = false;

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
      (session.profile ? ' ・ プロファイル: ' + esc(session.profile) : "") +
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
        // A select populated from the endpoint's GET /models, with a "custom"
        // entry that reveals a text input for ids the list does not contain.
        html += '<div class="field"><label>' + esc(label) + ' — モデル</label>' +
          '<div class="modelrow">' +
          '<select id="' + key + '-model-select"></select>' +
          '<input id="' + key + '-model" type="text" placeholder="モデルIDを入力" style="display:none" />' +
          '</div>' +
          '<div class="keysrc" id="' + key + '-modelsrc"></div></div>' +
          '<div class="field"><label>' + esc(label) + ' — URL</label>' +
          '<input id="' + key + '-url" type="text" /></div>' +
          '<div class="field"><label>' + esc(label) + ' — APIキー</label>' +
          '<div class="keyrow"><input id="' + key + '-key" type="password" autocomplete="off" />' +
          '<button class="clear-key" data-unit="' + key + '" title="settings.json に保存したAPIキーを削除">削除</button></div>' +
          '<div class="keysrc" id="' + key + '-src"></div></div>';
      }
      html += '<button class="save" id="save-settings">保存</button>' +
        '<p class="note">モデル一覧は接続先の <kbd>/models</kbd> から取得します（URL と APIキーを保存すると再取得）。' +
        '一覧に無いモデルは「（手入力）」を選んで入力できます。<br>' +
        'APIキー欄を空のまま保存しても保存値は変わりません（変更するときだけ入力）。「削除」は settings.json の値を消します。<br>' +
        '<strong>注意:</strong> settings.json の保存値は Settings Sync の対象になり得ます。端末外に同期したくない場合は ' +
        '<kbd>MAGI: APIキーを設定</kbd>（SecretStorage）を使ってください。</p></div>';
      box.innerHTML = html;
      box.querySelectorAll("button.clear-key").forEach((button) => {
        button.addEventListener("click", () => {
          const unit = button.getAttribute("data-unit");
          vscode.postMessage({ command: "clearApiKey", unit: unit });
        });
      });
      // "custom" mode shows the free-text input next to the select.
      for (const pair of units) {
        const key = pair[0];
        const selectEl = $(key + "-model-select");
        if (!selectEl) continue;
        selectEl.addEventListener("change", () => {
          const inputEl = $(key + "-model");
          if (!inputEl) return;
          const custom = selectEl.value === "__custom__";
          inputEl.style.display = custom ? "block" : "none";
          if (custom && !inputEl.value) inputEl.value = "";
        });
      }
      $("save-settings").addEventListener("click", () => {
        const entries = {};
        for (const key of ["melchior", "balthasar", "casper"]) {
          const selectEl = $(key + "-model-select");
          const modelEl = $(key + "-model");
          const urlEl = $(key + "-url");
          const keyEl = $(key + "-key");
          const picked = selectEl ? selectEl.value : "";
          // Empty means "no model chosen"; only __custom__ reads the text box.
          const model = picked === "__custom__"
            ? (modelEl ? modelEl.value.trim() : "")
            : picked;
          entries[key] = {
            model: model,
            baseUrl: urlEl ? urlEl.value.trim() : "",
            apiKey: keyEl ? keyEl.value.trim() : "",
          };
        }
        vscode.postMessage({ command: "saveSettings", entries: entries });
      });
    }
    for (const key of ["melchior", "balthasar", "casper"]) {
      const data = (S.settings && S.settings[key]) || { model: "", baseUrl: "", apiKeySet: false };
      const unit = key.toUpperCase();
      const selectEl = $(key + "-model-select");
      const modelEl = $(key + "-model");
      const urlEl = $(key + "-url");
      const keyEl = $(key + "-key");

      if (selectEl) {
        const list = ((S.defaults && S.defaults.models) || {})[unit] || [];
        const errors = ((S.defaults && S.defaults.modelErrors) || {})[unit];
        const configured = data.model || "";
        const wanted = configured;
        // Build: endpoint models, the configured value, and a custom entry.
        const ids = list.slice();
        if (wanted && !ids.includes(wanted)) {
          ids.unshift(wanted);
        }
        if (document.activeElement !== selectEl) {
          selectEl.innerHTML = "";
          // Explicit "not selected" entry: never auto-pick a model on save.
          const none = document.createElement("option");
          none.value = "";
          none.textContent = "（未選択＝既定モデル）";
          if (!configured) none.selected = true;
          selectEl.appendChild(none);
          for (const id of ids) {
            const opt = document.createElement("option");
            opt.value = id;
            opt.textContent = id + (list.includes(id) ? "" : "（設定値）");
            if (id === wanted) opt.selected = true;
            selectEl.appendChild(opt);
          }
          const custom = document.createElement("option");
          custom.value = "__custom__";
          custom.textContent = "（手入力）";
          selectEl.appendChild(custom);
        }
        const isCustom = selectEl.value === "__custom__";
        if (modelEl) {
          modelEl.style.display = isCustom ? "block" : "none";
          if (isCustom && document.activeElement !== modelEl) {
            modelEl.value = configured;
          }
        }
        const srcEl = $(key + "-modelsrc");
        if (srcEl) {
          srcEl.textContent = errors
            ? "一覧を取得できません: " + errors
            : list.length > 0
              ? list.length + " 件のモデルを取得"
              : "一覧が空です（URL と APIキーを確認して保存してください）";
        }
      } else if (modelEl && document.activeElement !== modelEl) {
        modelEl.value = data.model || "";
      }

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
    const effort = {};
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("effort-" + key);
      if (el) effort[key.toUpperCase()] = el.value;
    }
    // Only units with a chosen model take part; an empty value means the user
    // explicitly deselected that seat.
    const models = {}, participants = [];
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("model-" + key);
      const unit = key.toUpperCase();
      const value = el ? el.value : "";
      if (value) {
        models[unit] = value;
        participants.push(unit);
      }
    }
    if (participants.length === 0) {
      setNotice("参加するモデルを1つ以上選んでください（一覧が出ない場合は ⚙ 設定 でAPIキーを確認）。");
      return;
    }
    setNotice("");
    submitPending = true;
    $("send").disabled = true;
    const modeEl = $("mode");
    const profileEl = $("profile");
    vscode.postMessage({
      command: "submit",
      topic: text,
      // Read the control's live value: S may lag behind the user's last pick.
      mode: modeEl ? modeEl.value : (S ? S.defaults.mode : "consult"),
      profile: profileEl ? profileEl.value : (S ? S.defaults.profile : ""),
      participants: participants,
      models: models,
      efforts: effort,
    });
    input.value = "";
  }

  function setNotice(text) {
    const el = $("notice");
    if (!el) return;
    el.textContent = text || "";
    el.style.display = text ? "block" : "none";
  }

  function setMode(mode) {
    if (!S) return;
    S.defaults.mode = mode;
    vscode.postMessage({ command: "defaults", mode: mode });
  }

  function renderProfiles() {
    const el = $("profile");
    if (!el || !S) return;
    if (document.activeElement === el) return;
    const selected = S.defaults.profile || "";
    const names = (S.defaults.profiles || []).slice();
    el.innerHTML = "";
    const base = document.createElement("option");
    base.value = "";
    base.textContent = "プロファイル: 基底";
    el.appendChild(base);
    for (const name of names) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = "プロファイル: " + name;
      el.appendChild(opt);
    }
    // Keep a selected profile visible if the registry was edited concurrently.
    if (selected && !names.includes(selected)) {
      const opt = document.createElement("option");
      opt.value = selected;
      opt.textContent = "プロファイル: " + selected + "（未登録）";
      el.appendChild(opt);
    }
    el.value = selected;
    el.title = names.length > 0
      ? "プロファイル（MAGI_PROFILES: " + names.join(", ") + "）"
      : "プロファイル（MAGI_PROFILES が未設定）";
  }

  function renderModels() {
    const models = (S.defaults.models) || {};
    const current = (S.defaults.modelIds) || {};
    const errors = (S.defaults.modelErrors) || {};
    for (const key of ["melchior", "balthasar", "casper"]) {
      const el = $("model-" + key);
      if (!el) continue;
      const unit = key.toUpperCase();
      const list = models[unit] || [];
      const selected = current[unit] || "";
      const wanted = el.value || selected;
      const label = el.parentElement.querySelector("span");
      el.title = errors[unit] ? "一覧を取得できません: " + errors[unit] : "モデル";
      if (label) label.textContent = errors[unit] ? unit[0] + "!" : unit[0];
      el.innerHTML = "";

      // "(不参加)" lets a unit be left out of the run explicitly.
      const skip = document.createElement("option");
      skip.value = "";
      skip.textContent = "（不参加）";
      el.appendChild(skip);

      // "(設定値)" keeps the configured model usable even when the endpoint
      // list is empty or the configured id is not in it.
      const configured = (S.defaults.configuredModels || {})[unit] || "";
      if (configured && !list.includes(configured)) {
        const opt = document.createElement("option");
        opt.value = configured;
        opt.textContent = configured + "（設定値）";
        // Only pre-select settings when the user has never chosen for this seat.
        const explicit = Object.prototype.hasOwnProperty.call(
          S.defaults.modelIds || {}, unit);
        if (explicit && wanted === configured) opt.selected = true;
        el.appendChild(opt);
      }

      const ids = list.slice();
      if (wanted && !ids.includes(wanted) && wanted !== configured) {
        ids.unshift(wanted);
      }

      for (const id of ids) {
        const opt = document.createElement("option");
        opt.value = id;
        opt.textContent = id;
        if (id === (document.activeElement === el ? wanted : selected)) opt.selected = true;
        el.appendChild(opt);
      }

      // An explicitly empty selection means "不参加" and must stick.
      const explicitlyEmpty = S.defaults.modelIds && S.defaults.modelIds[unit] === "";
      if (explicitlyEmpty) {
        el.value = "";
      } else if (el.options.length === 1 && configured) {
        el.value = configured;
      }
    }
  }

  function initBar() {
    $("new-session").addEventListener("click", () => vscode.postMessage({ command: "newSession" }));
    $("mode").addEventListener("change", () => {
      vscode.postMessage({ command: "defaults", mode: $("mode").value });
    });
    $("profile").addEventListener("change", () => {
      vscode.postMessage({ command: "defaults", profile: $("profile").value });
    });
    for (const key of ["melchior", "balthasar", "casper"]) {
      const modelEl = $("model-" + key);
      if (modelEl) {
        modelEl.addEventListener("change", () => {
          // Send all three seats including empty ("不参加") values: an empty
          // value is a deliberate deselection and must survive re-rendering.
          const models = {};
          for (const other of ["melchior", "balthasar", "casper"]) {
            const sel = $("model-" + other);
            if (sel) models[other.toUpperCase()] = sel.value;
          }
          vscode.postMessage({ command: "defaults", models: models });
        });
      }
      const toggle = document.querySelector('.effort-toggle[data-unit="' + key + '"]');
      if (toggle) {
        toggle.addEventListener("click", () => {
          effortOpen = !effortOpen;
          const row = $("effortrow");
          if (row) row.style.display = effortOpen ? "flex" : "none";
          document.querySelectorAll(".effort-toggle").forEach((b) => {
            b.classList.toggle("open", effortOpen);
            b.textContent = effortOpen ? "▼" : "▲";
          });
        });
      }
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
    renderProfiles();
    renderModels();
    const modeEl = $("mode");
    if (modeEl && document.activeElement !== modeEl) {
      modeEl.value = S.defaults.mode;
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
    <div class="unitrow">
      <label class="unitcell" title="メルキオールのモデル">
        <span>M</span>
        <select id="model-melchior" data-unit="MELCHIOR"></select>
        <button class="effort-toggle" data-unit="melchior" title="推論強度を選択">▲</button>
      </label>
      <label class="unitcell" title="バルタザールのモデル">
        <span>B</span>
        <select id="model-balthasar" data-unit="BALTHASAR"></select>
        <button class="effort-toggle" data-unit="balthasar" title="推論強度を選択">▲</button>
      </label>
      <label class="unitcell" title="カスパーのモデル">
        <span>C</span>
        <select id="model-casper" data-unit="CASPER"></select>
        <button class="effort-toggle" data-unit="casper" title="推論強度を選択">▲</button>
      </label>
    </div>
    <div class="effortrow" id="effortrow" style="display:none">
      <label class="effort" title="メルキオールの推論強度">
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
      <label class="effort" title="バルタザールの推論強度">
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
      <label class="effort" title="カスパーの推論強度">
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
      <select class="iconbtn" id="mode" title="モード">
        <option value="consult">相談</option>
        <option value="plan">立案</option>
        <option value="review">審査</option>
        <option value="veto">否決</option>
      </select>
      <select class="iconbtn" id="profile" title="プロファイル">
        <option value="">プロファイル: 基底</option>
      </select>
      <button class="iconbtn" id="history" title="履歴">履歴</button>
      <button class="iconbtn" id="log" title="ログ">ログ</button>
      <span class="spacer"></span>
      <button class="send" id="send">送信 ▶</button>
    </div>
    <div class="notice" id="notice" style="display:none"></div>
  </div>

  <script nonce="GUID_PLACEHOLDER">${SCRIPT}</script>
</body>
</html>`;
}
