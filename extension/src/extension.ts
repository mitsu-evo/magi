import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as vscode from "vscode";
import {
  defaultEnvFile,
  inspectUnitConfig,
  listProfiles,
  loadUnitConfig,
  resolveProfileName,
  DEFAULT_BASE_URL,
} from "../../src/core/config.js";
import { DEFAULT_TIMEOUT_MS } from "../../src/core/engine.js";
import { loadEnvFileInto } from "../../src/core/envfile.js";
import { UNITS } from "../../src/core/types.js";
import type { UnitConfig, UnitId } from "../../src/core/types.js";
import {
  magiConsult,
  magiPlan,
  magiReview,
  magiVeto,
} from "../../src/core/engine.js";
import { SNIPPET_TARGETS, httpUrl, mcpSnippet } from "../../src/core/snippets.js";
import { SECRET_KEYS, resolveUnitConfigs, resolveApiKeyForUrl } from "./config.js";
import { renderConsult, renderPlan, renderReview, renderVeto } from "./markdown.js";
import { applyNonce, buildGuideHtml } from "./guide-webview.js";
import type { GuideSnippet } from "./guide-webview.js";
import { buildResultHtml } from "./result-webview.js";
import { buildLiveHtml } from "./live-webview.js";
import type { LiveViewState, UiSession, UiSettingsEntry } from "./live-webview.js";
import { live } from "../../src/core/live.js";
import type { LiveMode, LiveRun } from "../../src/core/live.js";
import type { MagiCallOptions } from "../../src/core/engine.js";
import type { ReasoningEffort } from "../../src/core/types.js";
import { supportsReasoningEffort } from "../../src/providers/openaiCompatible.js";
import { listModels } from "../../src/providers/openaiCompatible.js";

const UNIT_LABEL: Record<UnitId, string> = {
  MELCHIOR: "MELCHIOR-1 (科学者)",
  BALTHASAR: "BALTHASAR-2 (母)",
  CASPER: "CASPER-3 (実用性)",
};

let secretStorage: vscode.SecretStorage | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let globalState: vscode.Memento | undefined;
let extensionContext: vscode.ExtensionContext | undefined;

export function activate(context: vscode.ExtensionContext): void {
  extensionContext = context;
  secretStorage = context.secrets;
  globalState = context.globalState;
  const channel = vscode.window.createOutputChannel("MAGI");
  outputChannel = channel;
  context.subscriptions.push(channel);
  profileInitialised = false;
  liveDefaults = { ...liveDefaults, profile: "" };
  initialiseProfileDefault();

  const register = (id: string, handler: () => Promise<void>): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, async () => {
        try {
          await handler();
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          channel.appendLine(`[error] ${id}: ${message}`);
          await vscode.window.showErrorMessage(`MAGI: ${message}`);
        }
      }),
    );
  };

  register("magi.consult", () => runConsult(channel));
  register("magi.plan", () => runPlan(channel));
  register("magi.review", () => runReview(channel));
  register("magi.veto", () => runVeto(channel));
  register("magi.setApiKey", () => runSetApiKey());
  register("magi.importEnvFile", () => runImportEnvFile(channel));
  register("magi.openHistory", () => runOpenHistory());
  register("magi.showOutput", async () => channel.show());
  register("magi.mcp.toggleTransport", () => runToggleTransport());
  register("magi.mcp.startServer", () => runStartServer());
  register("magi.mcp.stopServer", async () => runStopServer());
  register("magi.mcp.restartServer", () => runRestartServer());
  register("magi.mcp.copyConfig", () => runCopyConfig());
  register("magi.mcp.guide", () => runGuide());
  register("magi.installSkill", () => runInstallSkill());
  register("magi.openLive", async () => {
    await vscode.commands.executeCommand("magi.live.focus");
  });
  // Opens the sidebar settings page (the gear view inside the MAGI window).
  register("magi.settings", async () => {
    openSettingsRequested = true;
    await vscode.commands.executeCommand("magi.live.focus");
  });

  // Sidebar live view: parallel session tabs, per-session progress, bottom
  // input bar and a settings page. Runs started from other clients (via the
  // MCP server's /live) appear as tabs too.
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      "magi.live",
      {
        resolveWebviewView: (view) => {
          liveView = view;
          view.webview.options = { enableScripts: true };
          view.webview.html = applyNonce(buildLiveHtml(), generateNonce());
          lastSentState = "";
          view.webview.onDidReceiveMessage(async (message: ViewMessage) => {
            try {
              await handleLiveMessage(message);
            } catch (error) {
              outputChannel?.appendLine(
                `[live] ${message.command}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          });
          initialiseProfileDefault();
          // Resolve key presence (async) and include it in the first render.
          void refreshKeyPresence().then(() => postLive());
          // Fetch endpoint model lists for the selected profile so the
          // per-unit selects show that profile's models.
          void refreshModelLists(liveDefaults.profile || undefined).then((changed) => {
            if (changed) {
              postLive();
            }
          });
          view.onDidDispose(() => {
            liveView = undefined;
            stopLivePoller();
          });
          view.onDidChangeVisibility(() => {
            if (view.visible) {
              startLivePoller();
            } else {
              stopLivePoller();
            }
          });
          if (view.visible) {
            startLivePoller();
          }
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  // Status bar entry point (click -> command menu). Not in the palette.
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.text = "$(megaphone) MAGI";
  statusItem.tooltip = "MAGI System — 相談 / 立案 / 審査 / 否決 (クリックでメニュー)";
  statusItem.command = "magi.menu";
  statusItem.show();
  mcpStatusItem = statusItem;
  context.subscriptions.push(statusItem);
  updateMcpStatus();
  context.subscriptions.push(
    vscode.commands.registerCommand("magi.menu", async () => {
      const choice = await vscode.window.showQuickPick(
        [
          { label: "$(comment-discussion) 相談 (consult)", command: "magi.consult" },
          { label: "$(lightbulb) 立案 (plan)", command: "magi.plan" },
          { label: "$(checklist) 審査 (review)", command: "magi.review" },
          { label: "$(shield) 否決チェック (veto)", command: "magi.veto" },
          { label: "$(history) 履歴を開く", command: "magi.openHistory" },
          { label: "$(pulse) 審議パネルを開く", command: "magi.openLive" },
          { label: "$(gear) APIキーを設定", command: "magi.setApiKey" },
          { label: "$(settings-gear) 設定（モデル・URL・APIキー）", command: "magi.settings" },
          { separator: true, label: "MCPサーバー" },
          { label: "$(arrow-left-right) トランスポートを切替 (stdio ↔ http)", command: "magi.mcp.toggleTransport" },
          { label: "$(play) MCP HTTPサーバーを起動", command: "magi.mcp.startServer" },
          { label: "$(debug-stop) MCP HTTPサーバーを停止", command: "magi.mcp.stopServer" },
          { label: "$(debug-restart) MCP HTTPサーバーを再起動", command: "magi.mcp.restartServer" },
          { label: "$(clippy) MCP設定スニペットをコピー", command: "magi.mcp.copyConfig" },
          { label: "$(book) MCP導入ガイドを開く", command: "magi.mcp.guide" },
          { label: "$(tools) SKILL.md をエージェントにインストール", command: "magi.installSkill" },
        ],
        { placeHolder: "MAGIコマンドを選択" },
      );
      if (choice && !("separator" in choice)) {
        await vscode.commands.executeCommand(choice.command);
      }
    }),
  );
}

export function deactivate(): void {
  if (mcpProcess) {
    mcpProcess.child.kill();
    mcpProcess = undefined;
  }
  secretStorage = undefined;
  outputChannel = undefined;
  globalState = undefined;
  extensionContext = undefined;
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function settings(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("magi");
}

/** Finding #10: support ${workspaceFolder} and workspace-relative envFile. */
function resolveEnvFilePath(value: string): string {
  const folders = vscode.workspace.workspaceFolders ?? [];
  let resolved = value;
  if (folders.length > 0) {
    resolved = resolved.replace(/\$\{workspaceFolder\}/g, folders[0]!.uri.fsPath);
    if (!path.isAbsolute(resolved)) {
      resolved = path.join(folders[0]!.uri.fsPath, resolved);
    }
  }
  return resolved;
}

function profileEnvFile(): string | undefined {
  const configured = settings().get<string>("envFile");
  if (configured) {
    return resolveEnvFilePath(configured);
  }
  try {
    const fallback = defaultEnvFile();
    if (fsSync.existsSync(fallback)) {
      return fallback;
    }
  } catch {
    // Bundled CJS builds may not expose import.meta.url; try known roots next.
  }
  const candidates = [
    extensionContext?.extensionPath ? path.join(extensionContext.extensionPath, "..", ".env.local") : "",
    path.join(process.cwd(), ".env.local"),
  ].filter(Boolean);
  return candidates.find((candidate) => fsSync.existsSync(candidate));
}

function profileNames(): string[] {
  try {
    return listProfiles({ envFile: profileEnvFile() });
  } catch (error) {
    outputChannel?.appendLine(
      `[profiles] ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}

function initialProfileName(): string {
  try {
    return resolveProfileName(undefined, { envFile: profileEnvFile() }) ?? "";
  } catch (error) {
    outputChannel?.appendLine(
      `[profiles] ${error instanceof Error ? error.message : String(error)}`,
    );
    return "";
  }
}

function initialiseProfileDefault(): void {
  if (profileInitialised) {
    return;
  }
  profileInitialised = true;
  liveDefaults = { ...liveDefaults, profile: initialProfileName() };
}

async function resolveConfigs(profile?: string): Promise<Record<UnitId, UnitConfig>> {
  return resolveUnitConfigs(settings(), secretStorage, {
    log: (line) => outputChannel?.appendLine(line),
    resolvePath: resolveEnvFilePath,
    ...(profile ? { profile } : {}),
  });
}

function getSelectionText(): string | null {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return null;
  }
  const selection = editor.selection;
  if (!selection || selection.isEmpty) {
    return null;
  }
  const text = editor.document.getText(selection);
  return text.trim() ? text : null;
}

/** Explicit send-scope confirmation (BALTHASAR requirement, finding #8):
 * the user must see that the selection leaves the machine and where. */
async function askIncludeSelection(selection: string, configs: Record<UnitId, UnitConfig>): Promise<boolean> {
  const hosts = destinationSummary(configs);
  const choice = await vscode.window.showQuickPick(
    [
      {
        label: "選択範囲をコンテキストに含める",
        detail: `選択範囲 (${selection.length} 文字) は外部API (${hosts}) に送信されます`,
      },
      {
        label: "含めない（コンテキストなしで実行）",
        detail: "選択範囲を送信せずに実行します",
      },
    ],
    { placeHolder: "選択範囲をコンテキストとして送信しますか？" },
  );
  return choice?.label.startsWith("選択範囲") ?? false;
}

async function askContext(configs: Record<UnitId, UnitConfig>): Promise<string> {
  const selection = getSelectionText();
  if (selection && (await askIncludeSelection(selection, configs))) {
    return selection;
  }
  return "";
}

async function askInput(prompt: string) {
  return vscode.window.showInputBox({ prompt, ignoreFocusOut: true });
}

function numSetting(name: string, fallback: number): number {
  const value = settings().get<number>(name);
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function timeoutMs(): number {
  return Math.min(600_000, Math.max(10_000, numSetting("timeoutMs", DEFAULT_TIMEOUT_MS)));
}

// ---------------------------------------------------------------------------
// output / history
// ---------------------------------------------------------------------------

interface HistoryEntry {
  date: string;
  mode: string;
  title: string;
  markdown: string;
}

function historyEnabled(): boolean {
  return settings().get<boolean>("historyEnabled") ?? true;
}

function loadHistory(): HistoryEntry[] {
  return globalState?.get<HistoryEntry[]>("magi.history") ?? [];
}

async function appendHistory(mode: string, title: string, markdown: string): Promise<void> {
  if (!globalState || !historyEnabled()) {
    return;
  }
  const limit = numSetting("historyLimit", 20);
  const entry: HistoryEntry = {
    date: new Date().toISOString(),
    mode,
    title,
    markdown,
  };
  await globalState.update("magi.history", [entry, ...loadHistory()].slice(0, limit));
}

/** Opens the result in the MAGI result webview panel (plus history / optional file save). */
async function openResult(mode: string, title: string, markdown: string): Promise<void> {
  const date = new Date().toISOString();
  await appendHistory(mode, title, markdown);

  // Optional silent file save (no editor tab); the webview is the display.
  if ((settings().get<boolean>("saveResultsToWorkspace") ?? false) &&
      (vscode.workspace.workspaceFolders ?? []).length > 0) {
    const dir = path.join(vscode.workspace.workspaceFolders![0]!.uri.fsPath, ".magi");
    await fs.mkdir(dir, { recursive: true });
    const stamp = date.replace(/[:.]/g, "-").slice(0, 19);
    await fs.writeFile(path.join(dir, `${stamp}-${mode}.md`), markdown, "utf-8");
  }

  await showResultPanel({ mode, title, date, markdown });
}

// ---------------------------------------------------------------------------
// Result webview panel: rendered deliberation output with save/copy toolbar
// ---------------------------------------------------------------------------

interface ResultPanelState {
  mode: string;
  title: string;
  date: string;
  markdown: string;
}

let resultPanel: vscode.WebviewPanel | undefined;
let resultState: ResultPanelState | undefined;

function resultHtml(nonce: string): string {
  if (!resultState) {
    return "";
  }
  return applyNonce(
    buildResultHtml({
      mode: resultState.mode,
      title: resultState.title,
      date: resultState.date,
      markdown: resultState.markdown,
    }),
    nonce,
  );
}

async function showResultPanel(state: ResultPanelState): Promise<void> {
  resultState = state;
  if (resultPanel) {
    resultPanel.webview.html = resultHtml(generateNonce());
    resultPanel.reveal(vscode.ViewColumn.Beside);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    "magi.result",
    `MAGI: ${state.mode} — ${state.title.slice(0, 40)}`,
    vscode.ViewColumn.Beside,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  resultPanel = panel;
  panel.webview.html = resultHtml(generateNonce());

  panel.webview.onDidReceiveMessage(
    async (message: { command?: string; url?: string }) => {
      const current = resultState;
      if (!current) {
        return;
      }
      if (message.command === "copy") {
        await vscode.env.clipboard.writeText(current.markdown);
        await vscode.window.showInformationMessage("MAGI: 審議結果をクリップボードにコピーしました。");
        return;
      }
      if (message.command === "save") {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const defaultUri = folders.length > 0
          ? vscode.Uri.file(path.join(folders[0]!.uri.fsPath, ".magi", `${stamp}-${current.mode}.md`))
          : vscode.Uri.file(`${stamp}-${current.mode}.md`);
        const target = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { Markdown: ["md"] },
        });
        if (target) {
          await vscode.workspace.fs.writeFile(target, Buffer.from(current.markdown, "utf-8"));
          await vscode.window.showInformationMessage(`MAGI: 保存しました (${target.fsPath})`);
        }
        return;
      }
      if (message.command === "close") {
        resultPanel?.dispose();
        return;
      }
      if (message.command === "openLink" && typeof message.url === "string") {
        try {
          const url = vscode.Uri.parse(message.url);
          if ((url.scheme === "http" || url.scheme === "https") &&
              url.fsPath === "" && url.authority === new URL(message.url).hostname) {
            await vscode.env.openExternal(url);
          }
        } catch {
          // Ignore malformed links; the panel never navigates itself.
        }
        return;
      }
    },
  );

  panel.onDidDispose(() => {
    resultPanel = undefined;
  });
}

async function runOpenHistory(): Promise<void> {
  const history = loadHistory();
  if (history.length === 0) {
    await vscode.window.showInformationMessage("MAGI: 履歴はまだありません。");
    return;
  }
  const choice = await vscode.window.showQuickPick(
    history.map((entry, index) => ({
      label: `$(history) ${entry.mode} — ${entry.title.slice(0, 60)}`,
      detail: `${entry.date}${index === 0 ? "（最新）" : ""}`,
      entry,
    })),
    { placeHolder: "開く履歴を選択（新しい順）" },
  );
  if (!choice) {
    return;
  }
  await showResultPanel({
    mode: choice.entry.mode,
    title: choice.entry.title,
    date: choice.entry.date,
    markdown: choice.entry.markdown,
  });
}

async function withMagiProgress<T>(title: string, task: () => Promise<T>): Promise<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title },
    () => task(),
  );
}

/** Transparency (MAGI review finding #2): show where the context is sent. */
function destinationSummary(configs: Record<UnitId, UnitConfig>): string {
  const hosts = new Set<string>();
  for (const config of Object.values(configs)) {
    try {
      hosts.add(new URL(config.baseUrl).hostname);
    } catch {
      hosts.add(config.baseUrl);
    }
  }
  return [...hosts].join("+");
}

// ---------------------------------------------------------------------------
// live sidebar view: sessions, tabs, polling and engine wiring
// ---------------------------------------------------------------------------

let liveView: vscode.WebviewView | undefined;
let livePoller: ReturnType<typeof setInterval> | undefined;
let lastSentState = "";
/** Sessions closed by the user: they must not come back from polling. */
const closedSessionIds = new Set<string>();
/** Sessions whose result was closed; used to bound the map. */
const MAX_REMOTE_SESSIONS = 24;

/** Tab list owned by the extension (the engine's store holds run state). */
interface UiSessionRecord {
  sessionId: string;
  mode: LiveMode;
  topic: string;
  /** Named profile used for this run; empty means the legacy/base config. */
  profile?: string;
  result?: string;
  participantCount?: number;
}

let sessions: UiSessionRecord[] = [];
let activeSessionId: string | null = null;
/** Set by magi.settings so the next view render shows the settings page. */
let openSettingsRequested = false;
let liveDefaults = {
  mode: "consult" as string,
  profile: "",
  participants: ["MELCHIOR", "BALTHASAR", "CASPER"],
  reasoning: { MELCHIOR: "default", BALTHASAR: "default", CASPER: "default" } as Record<string, string>,
};
/** True once activate() loaded magi.reasoning into liveDefaults. */
let defaultsInitialised = false;
/** True once MAGI_PROFILE supplied the initial profile selection. */
let profileInitialised = false;
/** Profile-resolved model/baseUrl cache for the input bar. */
let profileModels: Record<string, string> = {};
let profileBaseUrls: Record<string, string> = {};
const remoteSessions = new Map<string, LiveRun>();
let sessionCounter = 0;

let acceptedSeq = 0;
/** Cached "is a key configured" per unit, refreshed asynchronously. */
let keyPresence: Record<string, boolean> = {};
let keyPresenceLoaded = false;

function newSessionRecord(mode: LiveMode, topic: string, profile = liveDefaults.profile): string {
  initialiseProfileDefault();
  // One-time: magi.reasoningEffort is the initial per-model effort. The legacy
  // magi.reasoning key (formerly a token cap) is deliberately NOT reused — it
  // meant something else, so silently carrying it over would change behaviour.
  if (!defaultsInitialised) {
    defaultsInitialised = true;
    const configured = settings().get<string>("reasoningEffort");
    if (configured && ["default", "minimal", "low", "medium", "high", "max"].includes(configured)) {
      liveDefaults = {
        ...liveDefaults,
        reasoning: { MELCHIOR: configured, BALTHASAR: configured, CASPER: configured },
      };
    }
  }
  const id = `tab-${Date.now()}-${++sessionCounter}`;
  sessions.push({ sessionId: id, mode, topic, profile });
  activeSessionId = id;
  return id;
}

/** Builds the state object the webview renders from. */
function liveUiState(): LiveViewState {
  initialiseProfileDefault();
  if (openSettingsRequested) {
    openSettingsRequested = false;
    activeSessionId = "__settings__";
  }
  const local = new Map(live.snapshots().map((run) => [run.sessionId, run] as const));
  const ui: UiSession[] = sessions.map((record) => {
    const run = local.get(record.sessionId) ?? remoteSessions.get(record.sessionId);
    return {
      sessionId: record.sessionId,
      mode: record.mode,
      topic: record.topic,
      profile: record.profile || undefined,
      startedAt: run?.startedAt ?? new Date().toISOString(),
      finishedAt: run?.finishedAt,
      units: run?.units ?? {},
      synthesis: run?.synthesis,
      verdict: run?.verdict,
      error: run?.error,
      hasResult: Boolean(record.result),
      participantCount: record.participantCount,
    };
  });
  // Runs started by other clients (MCP) show up as read-only tabs.
  for (const [sessionId, run] of remoteSessions) {
    if (sessions.some((record) => record.sessionId === sessionId)) {
      continue;
    }
    ui.push({
      sessionId,
      mode: run.mode,
      topic: run.topic,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      units: run.units,
      synthesis: run.synthesis,
      verdict: run.verdict,
      error: run.error,
    });
  }
  const configuredModel = (unit: Lowercase<UnitId>): string => {
    const fromProfile = liveDefaults.profile ? profileModels[unit.toUpperCase()] ?? "" : "";
    return fromProfile || (settings().get<string>(`${unit}.model`) ?? "");
  };
  const configuredModels = {
    MELCHIOR: configuredModel("melchior"),
    BALTHASAR: configuredModel("balthasar"),
    CASPER: configuredModel("casper"),
  };
  return {
    sessions: ui,
    activeId: activeSessionId,
    defaults: {
      ...liveDefaults,
      profiles: profileNames(),
      effortSupported: effortSupport(),
      models: modelLists,
      modelIds: {
        // An explicitly empty selection ("不参加") must win over the profile.
        MELCHIOR:
          modelSelections.MELCHIOR !== undefined
            ? modelSelections.MELCHIOR
            : configuredModels.MELCHIOR,
        BALTHASAR:
          modelSelections.BALTHASAR !== undefined
            ? modelSelections.BALTHASAR
            : configuredModels.BALTHASAR,
        CASPER:
          modelSelections.CASPER !== undefined
            ? modelSelections.CASPER
            : configuredModels.CASPER,
      },
      configuredModels,
      modelErrors,
    },
    settings: readUiSettings(),
    acceptedSeq,
  };
}

/** Cached model lists + selected model per unit (populated lazily). */
let modelLists: Record<string, string[]> = {};
let modelSelections: Record<string, string> = {};
let modelErrors: Record<string, string> = {};
let modelsFetching = false;

/**
 * Fetches each unit's model list from its endpoint (GET /models) using the
 * currently configured URL and key. Failures are logged and ignored: the UI
 * falls back to the model id already in settings.
 */
async function refreshModelLists(profile = liveDefaults.profile || undefined): Promise<boolean> {
  if (modelsFetching) {
    return false;
  }
  modelsFetching = true;
  let changed = false;
  const nextProfileModels: Record<string, string> = {};
  const nextProfileBaseUrls: Record<string, string> = {};
  const envFile = profileEnvFile();
  try {
    for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"] as const) {
      const lower = unit.toLowerCase();
      // SAFETY: a saved secret is only ever sent to the URL that was stored
      // together with it in settings.json (same object, same edit). If the
      // URL changed, the key is not sent at all — the user must re-enter it.
      let envConfig: { baseUrl: string; apiKey: string } | undefined;
      try {
        const loaded = loadUnitConfig(unit, {
          envFile,
          ...(profile ? { profile } : {}),
        });
        envConfig = { baseUrl: loaded.baseUrl, apiKey: loaded.apiKey };
        nextProfileModels[unit] = loaded.model;
        nextProfileBaseUrls[unit] = loaded.baseUrl;
      } catch {
        envConfig = undefined;
        try {
          const preview = inspectUnitConfig(unit, {
            envFile,
            ...(profile ? { profile } : {}),
          });
          nextProfileModels[unit] = preview.model;
        } catch {
          // The configured/secret model remains visible in the UI.
        }
      }
      const settingsUrl = settings().get<string>(`${lower}.baseUrl`);
      const settingsKey = settings().get<string>(`${lower}.apiKey`);
      const secretKey = await secretStorage?.get(SECRET_KEYS[unit]);
      // Same pairing rule as the deliberation path (single helper, so the
      // sidebar list and an actual run can never disagree about which key
      // may be used with which URL).
      const pairing = resolveApiKeyForUrl({
        unit,
        settingsKey,
        settingsUrl,
        secretKey,
        envKey: envConfig?.apiKey,
        envUrl: envConfig?.baseUrl,
      });
      const baseUrl = pairing.baseUrl;
      const apiKey = pairing.apiKey;

      if (!baseUrl) {
        continue;
      }
      if (!apiKey) {
        // Unauthenticated probe (many endpoints allow it); never guess a key.
        try {
          const ids = await listModels({ baseUrl, apiKey: "" });
          if (ids.length > 0) {
            modelLists = { ...modelLists, [unit]: ids };
            const next = { ...modelErrors };
            delete next[unit];
            modelErrors = next;
            changed = true;
            continue;
          }
        } catch {
          // fall through to the explanatory error below
        }
        modelErrors = {
          ...modelErrors,
          [unit]: settingsUrl && !settingsKey
            ? "このURL用のAPIキーが未登録です（⚙ 設定でこのURLのAPIキーを入力してください）"
            : "APIキーが未設定です（⚙ 設定で入力するか、MAGI: APIキーを設定 を実行）",
        };
        changed = true;
        continue;
      }
      try {
        const ids = await listModels({ baseUrl, apiKey });
        if (ids.length > 0) {
          if (JSON.stringify(ids) !== JSON.stringify(modelLists[unit])) {
            modelLists = { ...modelLists, [unit]: ids };
            changed = true;
          }
          if (modelErrors[unit]) {
            const next = { ...modelErrors };
            delete next[unit];
            modelErrors = next;
            changed = true;
          }
        } else {
          modelErrors = { ...modelErrors, [unit]: "モデル一覧が空でした" };
          changed = true;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        outputChannel?.appendLine(`[models] ${unit}: ${message}`);
        modelErrors = { ...modelErrors, [unit]: message.slice(0, 120) };
        changed = true;
      }
    }
  } finally {
    profileModels = nextProfileModels;
    profileBaseUrls = nextProfileBaseUrls;
    modelsFetching = false;
  }
  return changed;
}

/** Whether each unit's endpoint is known to accept reasoning_effort. */
function effortSupport(): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"] as const) {
    const lower = unit.toLowerCase();
    const baseUrl =
      profileBaseUrls[unit] ??
      settings().get<string>(`${lower}.baseUrl`) ??
      DEFAULT_BASE_URL[unit];
    result[unit] = supportsReasoningEffort(baseUrl);
  }
  return result;
}

function readUiSettings(): { melchior: UiSettingsEntry; balthasar: UiSettingsEntry; casper: UiSettingsEntry } {
  const read = (unit: "melchior" | "balthasar" | "casper"): UiSettingsEntry => ({
    model: settings().get<string>(`${unit}.model`) ?? "",
    baseUrl: settings().get<string>(`${unit}.baseUrl`) ?? "",
    // Presence only — resolved (async) across SecretStorage/env/settings in
    // refreshKeyPresence(). Never the secret value itself.
    apiKeySet: keyPresence[unit] ?? Boolean(settings().get<string>(`${unit}.apiKey`)?.trim()),
  });
  return { melchior: read("melchior"), balthasar: read("balthasar"), casper: read("casper") };
}

/**
 * Resolves whether each unit has a key using the same precedence as
 * resolveUnitConfigs (SecretStorage → env/.env.local → settings.json) and
 * caches the booleans so the webview can render "configured / not".
 */
async function refreshKeyPresence(): Promise<boolean> {
  const envFileRaw = settings().get<string>("envFile");
  let envFile: string | undefined;
  if (envFileRaw) {
    envFile = extensionContext ? resolveEnvFilePath(envFileRaw) : envFileRaw;
  }
  const next: Record<string, boolean> = {};
  for (const unit of UNITS) {
    let present = false;
    try {
      const secret = secretStorage ? await secretStorage.get(SECRET_KEYS[unit]) : undefined;
      present = Boolean(secret);
    } catch {
      present = false;
    }
    if (!present) {
      try {
        loadUnitConfig(unit, { envFile });
        present = true;
      } catch {
        present = false;
      }
    }
    const lower = unit.toLowerCase();
    if (!present) {
      present = Boolean(settings().get<string>(`${lower}.apiKey`)?.trim());
    }
    next[lower] = present;
  }
  const changed = !keyPresenceLoaded || JSON.stringify(next) !== JSON.stringify(keyPresence);
  keyPresence = next;
  keyPresenceLoaded = true;
  return changed;
}

/** Pushes state to the webview; patches the DOM instead of reloading HTML. */
function postLive(): void {
  if (!liveView) {
    return;
  }
  const state = liveUiState();
  const serialized = JSON.stringify(state);
  if (serialized === lastSentState) {
    return;
  }
  lastSentState = serialized;
  void liveView.webview.postMessage({ type: "state", state });
}

function startLivePoller(): void {
  if (livePoller) {
    return;
  }
  livePoller = setInterval(async () => {
    try {
      const base = mcpUrl().replace(/\/mcp$/, "");
      const res = await fetch(`${base}/live`, { signal: AbortSignal.timeout(900) });
      if (!res.ok) {
        return;
      }
      const body = (await res.json()) as { sessions?: LiveRun[] };
      const incoming = body.sessions ?? [];
      let changed = false;
      // Replace (not merge) so sessions the server dropped disappear here too.
      const nextRemote = new Map<string, LiveRun>();
      for (const run of incoming) {
        if (closedSessionIds.has(run.sessionId)) {
          continue;
        }
        nextRemote.set(run.sessionId, run);
        changed = true;
      }
      // Forget results for sessions that ended remotely.
      for (const sessionId of remoteSessions.keys()) {
        if (!nextRemote.has(sessionId)) {
          changed = true;
        }
      }
      remoteSessions.clear();
      for (const [sessionId, run] of nextRemote) {
        remoteSessions.set(sessionId, run);
      }
      // Bound the map so a long-lived server cannot grow it without limit.
      while (remoteSessions.size > MAX_REMOTE_SESSIONS) {
        const oldest = remoteSessions.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        remoteSessions.delete(oldest);
      }
      if (changed) {
        postLive();
      }
    } catch {
      // Server not running or unreachable: local runs still drive the view.
    }
  }, 1000);
}

function stopLivePoller(): void {
  if (livePoller) {
    clearInterval(livePoller);
    livePoller = undefined;
  }
}

interface ViewMessage {
  command?: string;
  id?: string;
  sessionId?: string;
  unit?: string;
  topic?: string;
  mode?: string;
  profile?: string;
  participants?: string[];
  efforts?: Record<string, string>;
  models?: Record<string, string>;
  entries?: Record<string, { model?: string; baseUrl?: string; apiKey?: string }>;
}

async function handleLiveMessage(message: ViewMessage): Promise<void> {
  switch (message.command) {
    case "ready":
    case "requestState":
      postLive();
      return;
    case "newSession": {
      const record: UiSessionRecord = {
        sessionId: `tab-${Date.now()}-${++sessionCounter}`,
        mode: liveDefaults.mode as LiveMode,
        topic: "",
        profile: liveDefaults.profile,
      };
      sessions.push(record);
      activeSessionId = record.sessionId;
      postLive();
      return;
    }
    case "activate":
      if (typeof message.sessionId === "string") {
        activeSessionId = message.sessionId;
        postLive();
      }
      return;
    case "closeSession":
      if (typeof message.sessionId === "string") {
        closedSessionIds.add(message.sessionId);
        sessions = sessions.filter((record) => record.sessionId !== message.sessionId);
        remoteSessions.delete(message.sessionId);
        if (activeSessionId === message.sessionId) {
          activeSessionId = sessions.length > 0 ? sessions[sessions.length - 1]!.sessionId : null;
        }
        postLive();
      }
      return;
    case "openSettings":
      activeSessionId = "__settings__";
      postLive();
      return;
    case "defaults":
      if (message.mode) {
        liveDefaults = { ...liveDefaults, mode: message.mode };
      }
      if (typeof message.profile === "string") {
        const nextProfile = message.profile.trim();
        if (nextProfile !== liveDefaults.profile) {
          const names = profileNames();
          if (!nextProfile || names.includes(nextProfile)) {
            liveDefaults = { ...liveDefaults, profile: nextProfile };
            // A profile switch changes the models, so drop per-seat picks and
            // refresh the endpoint list for the new profile.
            modelSelections = {};
            modelLists = {};
            modelErrors = {};
            profileModels = {};
            profileBaseUrls = {};
            postLive();
            void refreshModelLists(nextProfile || undefined).then(() => postLive());
          } else {
            outputChannel?.appendLine(`[profiles] ignoring unknown profile "${nextProfile}"`);
          }
        }
      }
      if (Array.isArray(message.participants) && message.participants.length > 0) {
        liveDefaults = { ...liveDefaults, participants: message.participants };
      }
      if (message.efforts && typeof message.efforts === "object") {
        const next = { ...liveDefaults.reasoning };
        for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"]) {
          next[unit] = normalizeEffort(message.efforts[unit]);
        }
        liveDefaults = { ...liveDefaults, reasoning: next };
      }
      if (message.models && typeof message.models === "object") {
        const next = { ...modelSelections };
        for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"]) {
          // An empty value is meaningful: the user deselected that seat.
          const value = message.models[unit];
          if (typeof value === "string") {
            next[unit] = value.trim();
          }
        }
        modelSelections = next;
      }
      return;
    case "submit":
      await submitFromSidebar(message);
      return;
    case "saveSettings":
      await saveSidebarSettings(message.entries ?? {});
      return;
    case "clearApiKey": {
      const unit = message.unit;
      if (unit === "melchior" || unit === "balthasar" || unit === "casper") {
        const confirm = await vscode.window.showWarningMessage(
          `MAGI: ${unit.toUpperCase()} の settings.json に保存したAPIキーを削除しますか？` +
            `（SecretStorage と .env.local のキーは削除されません）`,
          { modal: true },
          "削除する",
        );
        if (confirm === "削除する") {
          await settings().update(`${unit}.apiKey`, undefined, vscode.ConfigurationTarget.Global);
          outputChannel?.appendLine(`[live] cleared ${unit}.apiKey from settings.json`);
          await refreshKeyPresence();
          postLive();
        }
      }
      return;
    }
    case "openResult": {
      const record = sessions.find((entry) => entry.sessionId === message.sessionId);
      if (record?.result) {
        await showResultPanel({
          mode: record.mode,
          title: record.topic,
          date: new Date().toISOString(),
          markdown: record.result,
        });
      }
      return;
    }
    case "saveResult": {
      const record = sessions.find((entry) => entry.sessionId === message.sessionId);
      if (record?.result) {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const defaultUri = folders.length > 0
          ? vscode.Uri.file(path.join(folders[0]!.uri.fsPath, ".magi", `${stamp}-${record.mode}.md`))
          : vscode.Uri.file(`${stamp}-${record.mode}.md`);
        const target = await vscode.window.showSaveDialog({
          defaultUri,
          filters: { Markdown: ["md"] },
        });
        if (target) {
          await vscode.workspace.fs.writeFile(target, Buffer.from(record.result, "utf-8"));
          await vscode.window.showInformationMessage(`MAGI: 保存しました (${target.fsPath})`);
        }
      }
      return;
    }
    case "run":
      // Sidebar buttons can only fire MAGI's own commands.
      if (typeof message.id === "string") {
        const runnable = new Set([
          "magi.consult",
          "magi.plan",
          "magi.review",
          "magi.veto",
          "magi.openHistory",
          "magi.showOutput",
        ]);
        if (runnable.has(message.id)) {
          await vscode.commands.executeCommand(message.id);
        }
      }
      return;
    default:
      return;
  }
}

async function saveSidebarSettings(
  entries: Record<string, { model?: string; baseUrl?: string; apiKey?: string }>,
): Promise<void> {
  for (const unit of ["melchior", "balthasar", "casper"] as const) {
    const entry = entries[unit];
    if (!entry) {
      continue;
    }
    if (entry.model !== undefined) {
      // Empty means "clear": remove the override so the built-in default model
      // is used again. A non-empty value is the newly picked model.
      await settings().update(
        `${unit}.model`,
        entry.model.trim() ? entry.model.trim() : undefined,
        vscode.ConfigurationTarget.Global,
      );
    }
    if (entry.baseUrl !== undefined) {
      const nextUrl = entry.baseUrl.trim();
      const prevUrl = settings().get<string>(`${unit}.baseUrl`) ?? "";
      const prevKey = settings().get<string>(`${unit}.apiKey`) ?? "";
      const urlChanged =
        prevUrl.trim().replace(/\/+$/, "") !== nextUrl.replace(/\/+$/, "");
      // Order matters: remove the old key BEFORE the URL moves, so an
      // interrupted save can only ever leave "no key", never a stale key
      // pointing at a host it was not entered for.
      if (prevKey && urlChanged && !entry.apiKey) {
        await settings().update(`${unit}.apiKey`, undefined, vscode.ConfigurationTarget.Global);
        outputChannel?.appendLine(`[live] ${unit}: URL changed, cleared the previously saved key`);
      }
      await settings().update(`${unit}.baseUrl`, nextUrl || undefined, vscode.ConfigurationTarget.Global);
    }
    // An explicit empty string clears the stored key; undefined (field left
    // untouched and empty) keeps whatever SecretStorage/.env provides.
    if (entry.apiKey) {
      await settings().update(`${unit}.apiKey`, entry.apiKey, vscode.ConfigurationTarget.Global);
    }
  }
  outputChannel?.appendLine("[live] settings saved from sidebar");
  await refreshKeyPresence();
  await refreshModelLists(liveDefaults.profile || undefined);
  postLive();
}

/** Allowed reasoning_effort values; anything else falls back to "default". */
const EFFORT_VALUES = ["default", "minimal", "low", "medium", "high", "max"] as const;

function normalizeEffort(value: unknown): ReasoningEffort {
  return typeof value === "string" && (EFFORT_VALUES as readonly string[]).includes(value)
    ? (value as ReasoningEffort)
    : "default";
}

/**
 * veto の拒否権席 (BALTHASAR) は省略できない。fail-safe を保つため、
 * 参加指定から外されていても強制的に含める。
 */
function ensureVetoSeat(participants: UnitId[]): UnitId[] {
  const set = new Set(participants.length > 0 ? participants : [...UNITS]);
  set.add("BALTHASAR");
  return UNITS.filter((unit) => set.has(unit));
}

/**
 * Runs a deliberation started from the sidebar input bar: creates (or reuses)
 * a tab, streams unit progress into it and stores the rendered result.
 */
async function submitFromSidebar(message: ViewMessage): Promise<void> {
  const topic = (message.topic ?? "").trim();
  if (!topic) {
    return;
  }
  // Acknowledge immediately so the webview releases its send lock even if
  // config resolution below fails.
  acceptedSeq++;
  const mode = (message.mode ?? liveDefaults.mode) as LiveMode;
  const profile = (message.profile ?? liveDefaults.profile).trim();
  const participants = (message.participants?.length ? message.participants : liveDefaults.participants) as UnitId[];
  const efforts = { ...liveDefaults.reasoning, ...(message.efforts ?? {}) };
  // Sidebar model selection wins for this run (one model per unit).
  const selections = { ...modelSelections, ...(message.models ?? {}) };

  const sessionId = newSessionRecord(mode, topic, profile);
  // Begin the run BEFORE resolving configs: if config resolution fails, the
  // error must land in this session (and the tab must show it), not in a
  // session that never existed.
  live.begin(sessionId, mode, topic, {
    MELCHIOR: "",
    BALTHASAR: "",
    CASPER: "",
  }, mode === "veto" ? ensureVetoSeat(participants) : participants);
  postLive();
  void liveView?.show(true);

  let configs: Record<UnitId, UnitConfig>;
  try {
    configs = await resolveConfigs(profile || undefined);
  } catch (error) {
    live.setError(sessionId, error instanceof Error ? error.message : String(error));
    live.finish(sessionId);
    postLive();
    return;
  }
  // Record the real models now that they are known.
  for (const unit of Object.keys(configs) as UnitId[]) {
    live.updateUnitModel(sessionId, unit, configs[unit].model);
  }
  // Per-unit provider reasoning effort (low/high/max…) — this is the model's
  // own knob, not a token budget. Invalid values are normalised to "default"
  // and the provider helper drops the field entirely for unsupported hosts.
  // A model is overridden only when the sidebar actually picked one, so a
  // model missing from the endpoint's list keeps the configured value.
  for (const unit of Object.keys(configs) as UnitId[]) {
    const effort = normalizeEffort(efforts[unit]);
    const selectedModel = selections[unit];
    configs[unit] = {
      ...configs[unit],
      model: selectedModel?.trim() ? selectedModel.trim() : configs[unit].model,
      reasoningEffort: effort === "default" ? undefined : effort,
    };
  }
  const effectiveParticipants = mode === "veto" ? ensureVetoSeat(participants) : participants;
  const record = sessions.find((entry) => entry.sessionId === sessionId);
  if (record) {
    record.participantCount = effectiveParticipants.length;
  }

  const callOptions: MagiCallOptions = {
    timeoutMs: timeoutMs(),
    participants: effectiveParticipants,
    onUnit: (unit, state) => {
      live.updateUnit(sessionId, unit, state);
      postLive();
    },
    onSynthesis: (state) => {
      live.setSynthesis(sessionId, state);
      postLive();
    },
  };

  try {
    const markdown = await withMagiProgress(
      `MAGI: ${participants.length}ユニットが${
        mode === "consult" ? "審議" : mode === "plan" ? "立案" : mode === "review" ? "審査" : "採決"
      }中...`,
      async () => {
        switch (mode) {
          case "plan": {
            const result = await magiPlan(configs, topic, "", callOptions);
            return renderPlan(result);
          }
          case "review": {
            const result = await magiReview(configs, topic, "", callOptions);
            return renderReview(result, {
              minSeverity: settings().get<string>("reviewMinSeverity") ?? "low",
            });
          }
          case "veto": {
            const result = await magiVeto(configs, topic, "", callOptions);
            live.setVerdict(sessionId, result.verdict);
            return renderVeto(result);
          }
          case "consult":
          default: {
            const result = await magiConsult(configs, topic, "", callOptions);
            return renderConsult(result);
          }
        }
      },
    );
    const record = sessions.find((entry) => entry.sessionId === sessionId);
    if (record) {
      record.result = markdown;
    }
    await appendHistory(mode, topic, markdown);
    live.finish(sessionId);
    postLive();
    await showResultPanel({ mode, title: topic, date: new Date().toISOString(), markdown });
  } catch (error) {
    live.setError(sessionId, error instanceof Error ? error.message : String(error));
    live.finish(sessionId);
    postLive();
    throw error;
  }
}

/** Runs one deliberation while mirroring every unit transition to the live view. */
async function runWithLive<T>(
  mode: LiveMode,
  topic: string,
  configs: Record<UnitId, UnitConfig>,
  call: (opts: MagiCallOptions) => Promise<T>,
  after?: (result: T, sessionId: string) => void,
): Promise<T> {
  const sessionId = newSessionRecord(mode, topic, liveDefaults.profile);
  lastRunSessionId = sessionId;
  live.begin(
    sessionId,
    mode,
    topic,
    Object.fromEntries(Object.entries(configs).map(([unit, config]) => [unit, config.model])) as Record<
      UnitId,
      string
    >,
  );
  postLive();
  void liveView?.show(true);
  const opts: MagiCallOptions = {
    timeoutMs: timeoutMs(),
    onUnit: (unit, state) => {
      live.updateUnit(sessionId, unit, state);
      postLive();
    },
    onSynthesis: (state) => {
      live.setSynthesis(sessionId, state);
      postLive();
    },
  };
  try {
    const result = await call(opts);
    after?.(result, sessionId);
    live.finish(sessionId);
    postLive();
    return result;
  } catch (error) {
    live.setError(sessionId, error instanceof Error ? error.message : String(error));
    live.finish(sessionId);
    postLive();
    throw error;
  }
}

/** Session that started most recently (used by command-based runs). */
let lastRunSessionId: string | null = null;

function sessionIdOfLastRun(): string {
  return lastRunSessionId ?? "";
}

// ---------------------------------------------------------------------------
// deliberation commands
// ---------------------------------------------------------------------------

async function runConsult(channel: vscode.OutputChannel): Promise<void> {
  const topic = await askInput("MAGIに相談する内容を入力してください");
  if (!topic) {
    return;
  }
  const configs = await resolveConfigs(liveDefaults.profile || undefined);
  const context = await askContext(configs);
  const result = await withMagiProgress(
    `MAGI: 3ユニットが審議中... (送信先: ${destinationSummary(configs)})`,
    async () => {
      const r = await runWithLive("consult", topic, configs, (opts) =>
        magiConsult(configs, topic, context, opts),
      );
      channel.appendLine(`[consult] topic=${topic.length}chars -> synthesis=${String(r.synthesis.summary ?? "").length}chars`);
      return r;
    },
  );
  await openResult("consult", topic, renderConsult(result));
}

async function runPlan(channel: vscode.OutputChannel): Promise<void> {
  const topic = await askInput("MAGIに立案させる目標・課題を入力してください");
  if (!topic) {
    return;
  }
  const configs = await resolveConfigs(liveDefaults.profile || undefined);
  const context = await askContext(configs);
  const result = await withMagiProgress(
    `MAGI: 3ユニットがプランを作成中... (送信先: ${destinationSummary(configs)})`,
    async () => {
      const r = await runWithLive("plan", topic, configs, (opts) => magiPlan(configs, topic, context, opts));
      channel.appendLine(`[plan] topic=${topic.length}chars -> ${r.plans.length} plans`);
      return r;
    },
  );
  await openResult("plan", topic, renderPlan(result));
}

async function runReview(channel: vscode.OutputChannel): Promise<void> {
  const selection = getSelectionText();
  const subject =
    selection ??
    (await askInput("レビュー対象（コード本体・diff・設計の要約）を入力してください"));
  if (!subject) {
    return;
  }
  const focus = (await askInput("特に見てほしい点（任意・空欄でスキップ）")) ?? "";
  const configs = await resolveConfigs(liveDefaults.profile || undefined);
  const result = await withMagiProgress(
    `MAGI: 3ユニットが審査中... (送信先: ${destinationSummary(configs)})`,
    async () => {
      const r = await runWithLive("review", subject.slice(0, 120), configs, (opts) =>
        magiReview(configs, subject, focus, opts),
      );
      channel.appendLine(`[review] subject=${subject.length}chars -> ${r.overall} (${r.totalFindings} findings)`);
      return r;
    },
  );
  await openResult(
    "review",
    subject.slice(0, 60),
    renderReview(result, { minSeverity: settings().get<string>("reviewMinSeverity") ?? "low" }),
  );
  if (result.overall === "critical") {
    await vscode.window.showWarningMessage(
      `MAGI審査: CRITICAL — 指摘 ${result.totalFindings} 件。詳細は出力されたMarkdownを確認してください。`,
    );
  }
}

async function runVeto(channel: vscode.OutputChannel): Promise<void> {
  const action = await askInput("実行しようとしている操作を入力してください（破壊的操作の前のみ）");
  if (!action) {
    return;
  }
  const configs = await resolveConfigs(liveDefaults.profile || undefined);
  const context = await askContext(configs);
  const result = await withMagiProgress(
    `MAGI: 3ユニットが採決中... (送信先: ${destinationSummary(configs)})`,
    async () => {
      const r = await runWithLive(
        "veto",
        action.slice(0, 120),
        configs,
        (opts) => magiVeto(configs, action, context, opts),
        (value) => live.setVerdict(sessionIdOfLastRun(), value.verdict),
      );
      channel.appendLine(`[veto] action=${action.length}chars -> ${r.verdict}`);
      return r;
    },
  );
  await openResult("veto", action.slice(0, 60), renderVeto(result));
  if (result.verdict.startsWith("REJECT")) {
    const reasons = Object.entries(result.votes)
      .filter(([, v]) => v.vote === "REJECT")
      .map(([unit, v]) => `${UNIT_LABEL[unit as UnitId]}: ${v.reason}`)
      .join("\n");
    await vscode.window.showWarningMessage(
      `MAGI否決 (${result.verdict}) — この操作を実行しないでください。`,
      { modal: true, detail: reasons || "(理由なし)" },
    );
  }
}

// ---------------------------------------------------------------------------
// setup commands
// ---------------------------------------------------------------------------

async function runSetApiKey(): Promise<void> {
  if (!secretStorage) {
    throw new Error("SecretStorage is not available");
  }
  const choice = await vscode.window.showQuickPick(
    UNITS.map((unit) => ({ label: UNIT_LABEL[unit], unit })),
    { placeHolder: "APIキーを設定するユニットを選択" },
  );
  if (!choice) {
    return;
  }
  // Finding #9: keys are global (per extension) — overwriting an existing
  // key silently could swap in a wrong key across workspaces. Confirm once.
  const existing = await secretStorage.get(SECRET_KEYS[choice.unit]);
  if (existing) {
    const overwrite = await vscode.window.showWarningMessage(
      `${choice.label} のAPIキーは既に登録されています。上書きしますか？`,
      { modal: true },
      "上書きする",
    );
    if (overwrite !== "上書きする") {
      return;
    }
  }
  const key = await vscode.window.showInputBox({
    prompt: `${choice.label} のAPIキーを入力（SecretStorageに保存され、settings.jsonには残りません）`,
    password: true,
    ignoreFocusOut: true,
  });
  if (!key) {
    return;
  }
  await secretStorage.store(SECRET_KEYS[choice.unit], key);
  outputChannel?.appendLine(`[config] ${choice.unit}: key updated via setApiKey (overwrite=${Boolean(existing)})`);
  await vscode.window.showInformationMessage(`MAGI: ${choice.label} のAPIキーを保存しました。`);
}

async function runImportEnvFile(channel: vscode.OutputChannel): Promise<void> {
  if (!secretStorage) {
    throw new Error("SecretStorage is not available");
  }
  const envFile = settings().get<string>("envFile") || defaultEnvFile();
  let content: string;
  try {
    content = await fs.readFile(envFile, "utf-8");
  } catch {
    throw new Error(`.env.local を読めませんでした: ${envFile}`);
  }
  const values: Record<string, string> = {};
  loadEnvFileInto(values, envFile);

  const found = UNITS.filter((unit) => values[`${unit}_API_KEY`]);
  if (found.length === 0) {
    await vscode.window.showInformationMessage(
      `MAGI: ${envFile} に <UNIT>_API_KEY が見つかりませんでした。`,
    );
    return;
  }
  const choice = await vscode.window.showQuickPick(
    found.map((unit) => ({
      label: UNIT_LABEL[unit],
      detail: `${unit}_API_KEY が見つかりました（元ファイルは変更しません）`,
      unit,
    })),
    { placeHolder: "SecretStorageに取り込むユニットを選択（複数選択可）", canPickMany: true },
  );
  if (!choice || choice.length === 0) {
    return;
  }
  // Finding #5/#9: importing over an existing SecretStorage key silently
  // disables a newly rotated .env.local key. Confirm once when conflicts.
  const existing = new Set<UnitId>();
  for (const item of choice) {
    if (await secretStorage.get(SECRET_KEYS[item.unit])) {
      existing.add(item.unit);
    }
  }
  if (existing.size > 0) {
    const overwrite = await vscode.window.showWarningMessage(
      `既に登録済みのキーがあります（${[...existing].map((u) => UNIT_LABEL[u]).join(", ")}）。上書きして取り込みますか？`,
      { modal: true },
      "上書きする",
    );
    if (overwrite !== "上書きする") {
      return;
    }
  }
  for (const item of choice) {
    await secretStorage.store(SECRET_KEYS[item.unit], values[`${item.unit}_API_KEY`]);
    channel.appendLine(`[import] ${item.unit} <- ${envFile}`);
  }
  await vscode.window.showInformationMessage(
    `MAGI: ${choice.length} ユニットのAPIキーをSecretStorageに取り込みました（元ファイルは変更していません）。`,
  );
}

// ---------------------------------------------------------------------------
// skill installation: SKILL.md -> agent skill folders (OpenCode, Claude Code,
// Kilo Code workspace rules). The skill teaches MCP-capable agents when and
// how to call the magi tools, so it ships with the extension.
// ---------------------------------------------------------------------------

interface SkillTarget {
  id: string;
  label: string;
  detail: string;
  /** Absolute path of the SKILL.md file to install. */
  file: string;
}

function skillTargets(): SkillTarget[] {
  const home = os.homedir();
  const folders = vscode.workspace.workspaceFolders ?? [];
  const targets: SkillTarget[] = [
    {
      id: "opencode",
      label: "OpenCode (グローバル)",
      detail: path.join("~", ".config", "opencode", "skills", "magi", "SKILL.md"),
      file: path.join(home, ".config", "opencode", "skills", "magi", "SKILL.md"),
    },
    {
      id: "claude",
      label: "Claude Code (グローバル)",
      detail: path.join("~", ".claude", "skills", "magi", "SKILL.md"),
      file: path.join(home, ".claude", "skills", "magi", "SKILL.md"),
    },
    {
      id: "kilo-global",
      label: "Kilo Code (グローバル)",
      detail: path.join("~", ".kilocode", "skills", "magi", "SKILL.md"),
      file: path.join(home, ".kilocode", "skills", "magi", "SKILL.md"),
    },
  ];
  if (folders.length > 0) {
    targets.push({
      id: "kilo-workspace",
      label: "Kilo Code (このワークスペース)",
      detail: path.join(folders[0]!.uri.fsPath, ".kilocode", "skills", "magi", "SKILL.md"),
      file: path.join(folders[0]!.uri.fsPath, ".kilocode", "skills", "magi", "SKILL.md"),
    });
  }
  return targets;
}

/** Bundled skill location: packaged as <ext>/skill/SKILL.md (prepare-package
 * copies it); in a repo checkout, fall back to the sibling repo folder. */
function bundledSkillPath(): string {
  const extensionPath = extensionContext?.extensionPath ?? ".";
  const bundled = path.join(extensionPath, "skill", "SKILL.md");
  if (fsSync.existsSync(bundled)) {
    return bundled;
  }
  return path.join(extensionPath, "..", "skill", "magi", "SKILL.md");
}

async function runInstallSkill(): Promise<void> {
  const source = bundledSkillPath();
  let content: string;
  try {
    content = await fs.readFile(source, "utf-8");
  } catch {
    throw new Error(`SKILL.md を読めませんでした: ${source}`);
  }
  // Substitute the machine-specific paths at install time: a skill committed
  // with one developer's absolute paths would be wrong everywhere else.
  const serverPath = mcpServerPath();
  content = content
    .split("{{MAGI_SERVER_PATH}}").join(serverPath)
    .split("{{MAGI_ENV_FILE}}").join(resolveEnvFilePath(settings().get<string>("envFile") ?? ""));
  const targets = skillTargets();
  const choice = await vscode.window.showQuickPick(
    targets.map((target) => ({ label: target.label, detail: target.detail, id: target.id })),
    { placeHolder: "SKILL.md のインストール先を選択（複数選択可）", canPickMany: true },
  );
  if (!choice || choice.length === 0) {
    return;
  }
  const installed: string[] = [];
  for (const item of choice) {
    const target = targets.find((entry) => entry.id === item.id)!;
    await fs.mkdir(path.dirname(target.file), { recursive: true });
    // A different existing content may be hand-edited: never overwrite silently.
    let existing: string | undefined;
    try {
      existing = await fs.readFile(target.file, "utf-8");
    } catch {
      existing = undefined;
    }
    if (existing !== undefined && existing !== content) {
      const overwrite = await vscode.window.showWarningMessage(
        `${target.file} は既に存在し、内容が異なります。上書きしますか？`,
        { modal: true },
        "上書きする",
      );
      if (overwrite !== "上書きする") {
        continue;
      }
    }
    await fs.writeFile(target.file, content, "utf-8");
    installed.push(target.file);
    outputChannel?.appendLine(`[skill] installed -> ${target.file}`);
  }
  if (installed.length === 0) {
    await vscode.window.showInformationMessage("MAGI: スキルのインストールはキャンセルされました。");
  } else {
    await vscode.window.showInformationMessage(
      `MAGI: SKILL.md を ${installed.length} 件所にインストールしました:\n${installed.join("\n")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// MCP server controls (transport switch / http server / config snippets)
// ---------------------------------------------------------------------------

interface McpServerProcess {
  child: import("node:child_process").ChildProcess;
  url: string;
}

let mcpProcess: McpServerProcess | undefined;
let mcpStatusItem: vscode.StatusBarItem | undefined;

function mcpServerPath(): string {
  const configured = settings().get<string>("mcp.serverPath");
  if (configured && configured.trim()) {
    return configured.trim();
  }
  // Repo checkout layout: <repo>/extension → <repo>/dist/mcp/server.js
  return path.join(extensionContext?.extensionPath ?? ".", "..", "dist", "mcp", "server.js");
}

function mcpTransport(): "stdio" | "http" {
  return settings().get<"stdio" | "http">("mcp.transport") ?? "stdio";
}

function mcpUrl(): string {
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  const urlHost = host.includes(":") ? `[${host.replace(/^\[|\]$/g, "")}]` : host;
  return `http://${urlHost}:${port}/mcp`;
}

function mcpHttpLogFile(): string {
  const logDir = path.join(os.homedir(), ".magi", "logs");
  fsSync.mkdirSync(logDir, { recursive: true });
  return path.join(logDir, "magi-http.err.log");
}

function updateMcpStatus(): void {
  if (!mcpStatusItem) {
    return;
  }
  const transport = mcpTransport();
  if (mcpProcess) {
    mcpStatusItem.text = "$(broadcast) MAGI http";
    mcpStatusItem.tooltip = `MCP HTTPサーバー稼働中 (${mcpProcess.url}) — クリックでメニュー`;
  } else {
    mcpStatusItem.text = "$(megaphone) MAGI";
    mcpStatusItem.tooltip = `MAGI — トランスポート: ${transport}（クリックでメニュー）`;
  }
}

async function runToggleTransport(): Promise<void> {
  const current = mcpTransport();
  const next = current === "stdio" ? "http" : "stdio";
  const confirm = await vscode.window.showQuickPick(
    [
      {
        label: `${next} に切り替える`,
        detail:
          next === "http"
            ? "HTTPは常駐型。複数クライアントから接続できる。設定スニペットをクライアント側に貼る必要がある"
            : "stdioはクライアントが自動起動する。常駐しない",
      },
      { label: "キャンセル" },
    ],
    { placeHolder: `現在: ${current} → 切り替え先を選択` },
  );
  if (!confirm || !confirm.label.startsWith(next)) {
    return;
  }
  await settings().update("mcp.transport", next, vscode.ConfigurationTarget.Global);
  outputChannel?.appendLine(`[mcp] transport -> ${next}`);
  updateMcpStatus();

  if (next === "http" && !mcpProcess) {
    const start = await vscode.window.showInformationMessage(
      "MAGI: httpモードに切り替えました。HTTPサーバーを今すぐ起動しますか？",
      "起動する",
      "後で",
    );
    if (start === "起動する") {
      await runStartServer();
    }
  }
  if (next === "stdio" && mcpProcess) {
    const stop = await vscode.window.showInformationMessage(
      "MAGI: stdioモードに切り替えました。稼働中のHTTPサーバーを停止しますか？",
      "停止する",
      "そのまま",
    );
    if (stop === "停止する") {
      runStopServer();
    }
  }
}

/** True when a MAGI HTTP server answers /healthz on host:port. */
async function isHttpUp(host: string, port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://${host}:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Kills the MAGI HTTP server we started, safely. Fail-open risk: "kill
 * whatever listens on the port" could target an unrelated process. So the
 * PID is recorded at start time and, at stop time, the process is verified
 * by command line (must be the magi server.js) before it is stopped.
 * Anything else → refuse with a message instead of killing blindly.
 */
async function killMagiServer(port: number, serverPath: string): Promise<{ killed: boolean; reason?: string }> {
  // The port is interpolated into a PowerShell command: only accept an
  // integer in range, otherwise refuse outright.
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { killed: false, reason: `invalid port ${port}` };
  }
  const recordedPid = globalState?.get<number>("mcp.http.pid");
  const listCommand =
    "$ids = (Get-NetTCPConnection -LocalPort " + port +
    " -State Listen -ErrorAction SilentlyContinue).OwningProcess | Sort-Object -Unique;" +
    "foreach ($id in $ids) { $cl = (Get-CimInstance Win32_Process -Filter (\"ProcessId = \" + $id)).CommandLine;" +
    "Write-Output (\"$id|$cl\") }";
  const listed = await new Promise<string>((resolve) => {
    const child = spawn("powershell", ["-NoProfile", "-Command", listCommand], {
      windowsHide: true,
    });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += String(chunk);
    });
    child.once("exit", () => resolve(out));
    child.once("error", () => resolve(""));
  });

  const lines = listed.split(/\r?\n/).filter((line) => line.includes("|"));
  if (lines.length === 0) {
    return { killed: false, reason: "port has no listener" };
  }
  // Require ALL of: listening on the port, the recorded PID (when present),
  // and a command line that runs this exact server.js file. Any single
  // signal alone is not enough to kill.
  const normalizedPath = serverPath.toLowerCase();
  const targets = lines.filter((line) => {
    const pid = Number(line.slice(0, line.indexOf("|")));
    const commandLine = line.slice(line.indexOf("|") + 1).toLowerCase();
    const pidMatches = recordedPid !== undefined && pid === recordedPid;
    const pathMatches = commandLine.includes(normalizedPath);
    return pidMatches && pathMatches;
  });
  if (targets.length === 0) {
    return {
      killed: false,
      reason:
        "the listener on this port does not match the recorded server (PID + command line); refusing to kill",
    };
  }
  // Without a recorded PID the match rests on the command line alone: put a
  // human in the loop instead of killing on that single weak signal.
  if (recordedPid === undefined) {
    const target = targets[0]!;
    const pid = Number(target.slice(0, target.indexOf("|")));
    const commandLine = target.slice(target.indexOf("|") + 1);
    const confirm = await vscode.window.showWarningMessage(
      `MAGI: ポート ${port} で MAGI サーバーと思われるプロセスを見つけました (PID ${pid})。\n${commandLine}\n停止しますか？`,
      { modal: true },
      "停止する",
    );
    if (confirm !== "停止する") {
      return { killed: false, reason: "user declined" };
    }
  }
  for (const target of targets) {
    const pid = Number(target.slice(0, target.indexOf("|")));
    if (Number.isFinite(pid) && pid > 0) {
      spawn("powershell", ["-NoProfile", "-Command", `Stop-Process -Id ${pid} -Force`], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
  }
  await globalState?.update("mcp.http.pid", undefined);
  return { killed: true };
}

async function runStartServer(quiet = false): Promise<void> {
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  const url = mcpUrl();
  if (await isHttpUp(host, port)) {
    if (quiet) {
      throw new Error(`停止後もMCP HTTPサーバーが応答しています (${url})`);
    }
    await vscode.window.showInformationMessage(
      `MAGI: MCP HTTPサーバーは既に稼働しています (${url})`,
    );
    return;
  }
  const serverPath = mcpServerPath();
  if (!fsSync.existsSync(serverPath)) {
    throw new Error(
      `server.js が見つかりません: ${serverPath}。npm run build を実行するか、magi.mcp.serverPath を設定してください。`,
    );
  }
  // Detached: the server outlives VS Code. stderr goes to a log file so
  // diagnostics survive the parent exit (stdout is MCP-quiet in http mode).
  const logFile = mcpHttpLogFile();
  const logFd = fsSync.openSync(logFile, "a");
  const child = spawn(process.execPath, [serverPath, "--transport", "http", "--host", host, "--port", String(port)], {
    detached: true,
    stdio: ["ignore", "ignore", logFd],
    windowsHide: true,
  });
  child.unref();
  fsSync.closeSync(logFd);
  // Record ownership metadata so the stop command can verify the target
  // before killing anything (fail-open kill-by-port is not acceptable).
  await globalState?.update("mcp.http.pid", child.pid);
  await globalState?.update("mcp.http.startedAt", new Date().toISOString());
  outputChannel?.appendLine(`[mcp] started (detached) pid=${child.pid} ${url} — log: ${logFile}`);

  // Wait until /healthz answers so we can report a real status.
  let up = false;
  for (let i = 0; i < 10 && !up; i++) {
    await new Promise((r) => setTimeout(r, 500));
    up = await isHttpUp(host, port);
  }
  if (!up) {
    throw new Error(`HTTPサーバーが5秒以内に応答しませんでした。ログ: ${logFile}`);
  }
  updateMcpStatus();

  if (!quiet) {
    const copy = await vscode.window.showInformationMessage(
      `MAGI: MCP HTTPサーバーを起動しました (${url})。VS Code を閉じても稼働します。`,
      "URLをコピー",
      "閉じる",
    );
    if (copy === "URLをコピー") {
      await vscode.env.clipboard.writeText(url);
    }
  }
}

async function runStopServer(quiet = false): Promise<void> {
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  if (mcpProcess) {
    mcpProcess.child.kill();
    mcpProcess = undefined;
    for (let i = 0; i < 6 && (await isHttpUp(host, port)); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (await isHttpUp(host, port)) {
      updateMcpStatus();
      throw new Error(`MCP HTTPサーバーが停止後も応答しています (${mcpUrl()})`);
    }
    updateMcpStatus();
    outputChannel?.appendLine("[mcp] stopped");
    if (!quiet) {
      vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーを停止しました。");
    }
    return;
  }
  if (!(await isHttpUp(host, port))) {
    if (!quiet) {
      vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーは起動していません。");
    }
    return;
  }
  const result = await killMagiServer(port, mcpServerPath());
  if (!result.killed) {
    throw new Error(
      `ポート ${port} のプロセスを停止しませんでした: ${result.reason ?? "unknown"}。` +
        `タスクマネージャーで確認して手動で停止してください。`,
    );
  }
  let stopped = false;
  for (let i = 0; i < 6 && !stopped; i++) {
    await new Promise((r) => setTimeout(r, 500));
    stopped = !(await isHttpUp(host, port));
  }
  if (!stopped) {
    updateMcpStatus();
    throw new Error(`ポート ${port} のプロセスを停止できませんでした。タスクマネージャーで node.exe を確認してください。`);
  }
  updateMcpStatus();
  outputChannel?.appendLine(`[mcp] stopped (port ${port})`);
  if (!quiet) {
    vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーを停止しました。");
  }
}

async function runRestartServer(): Promise<void> {
  const url = mcpUrl();
  const serverPath = mcpServerPath();
  if (!fsSync.existsSync(serverPath)) {
    throw new Error(
      `server.js が見つかりません: ${serverPath}。npm run build を実行するか、magi.mcp.serverPath を設定してください。`,
    );
  }
  outputChannel?.appendLine(`[mcp] restart requested (${url})`);
  let restartSucceeded = false;
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: "MAGI: HTTPサーバーを再起動中" },
    async (progress) => {
      progress.report({ message: "停止中…" });
      await runStopServer(true);
      progress.report({ message: "起動とhealthz確認中…" });
      try {
        await runStartServer(true);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        updateMcpStatus();
        outputChannel?.appendLine(`[mcp] restart failed after stop: ${detail}`);
        const action = await vscode.window.showErrorMessage(
          `MAGI: HTTPサーバーの再起動に失敗しました。状態を確認してください: ${detail}`,
          "出力ログを開く",
        );
        if (action === "出力ログを開く") {
          outputChannel?.show();
        }
        return;
      }
      restartSucceeded = true;
      updateMcpStatus();
      outputChannel?.appendLine(`[mcp] restarted (${url})`);
    },
  );
  if (!restartSucceeded) {
    return;
  }
  const copy = await vscode.window.showInformationMessage(
    `MAGI: MCP HTTPサーバーを再起動しました (${url})。`,
    "URLをコピー",
    "閉じる",
  );
  if (copy === "URLをコピー") {
    await vscode.env.clipboard.writeText(url);
  }
}

async function runCopyConfig(): Promise<void> {
  const transport = mcpTransport();
  const serverPath = mcpServerPath();
  const choice = await vscode.window.showQuickPick(
    SNIPPET_TARGETS.map((target) => ({
      label: target.label,
      target: target.id,
      snippetText: mcpSnippet(target.id, {
        transport,
        serverPath,
        host: settings().get<string>("mcp.host") || "127.0.0.1",
        port: settings().get<number>("mcp.port") ?? 8765,
      }),
    })),
    { placeHolder: `設定スニペットの貼り付け先を選択（現在のトランスポート: ${transport}）` },
  );
  if (!choice) {
    return;
  }
  await vscode.env.clipboard.writeText(choice.snippetText);
  outputChannel?.appendLine(`[mcp] snippet copied: ${choice.target} (${transport})`);
  await vscode.window.showInformationMessage(
    `MAGI: ${transport} 用の設定をクリップボードにコピーしました（${choice.label}）。設置先のJSONに貼り付けてください。`,
  );
}

// ---------------------------------------------------------------------------
// Guide webview: settings-style UI with copy buttons for every harness
// ---------------------------------------------------------------------------

let guidePanel: vscode.WebviewPanel | undefined;

function guideSnippets(): GuideSnippet[] {
  const transport = mcpTransport();
  const serverPath = mcpServerPath();
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  return SNIPPET_TARGETS.map((target) => ({
    id: target.id,
    label: target.label,
    code: mcpSnippet(target.id, { transport, serverPath, host, port }),
  }));
}

function guideHtml(nonce: string): string {
  const transport = mcpTransport();
  return applyNonce(
    buildGuideHtml({
      transport,
      snippets: guideSnippets(),
      httpUrl: transport === "http" ? mcpUrl() : undefined,
      serverCommand: `node ${mcpServerPath()} --transport http --host ${
        settings().get<string>("mcp.host") || "127.0.0.1"
      } --port ${settings().get<number>("mcp.port") ?? 8765}`,
    }),
    nonce,
  );
}

function postGuideState(panel: vscode.WebviewPanel): void {
  panel.webview.html = guideHtml(generateNonce());
}

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function runGuide(): Promise<void> {
  if (guidePanel) {
    guidePanel.reveal();
    postGuideState(guidePanel);
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    "magi.guide",
    "MAGI — MCP導入ガイド",
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: false },
  );
  guidePanel = panel;
  postGuideState(panel);

  panel.webview.onDidReceiveMessage(
    async (message: { command?: string; text?: string; transport?: string }) => {
      if (message.command === "copy" && typeof message.text === "string") {
        await vscode.env.clipboard.writeText(message.text);
        await vscode.window.showInformationMessage("MAGI: 設定をクリップボードにコピーしました。");
        return;
      }
      if (message.command === "setTransport" && (message.transport === "stdio" || message.transport === "http")) {
        await settings().update("mcp.transport", message.transport, vscode.ConfigurationTarget.Global);
        outputChannel?.appendLine(`[mcp] transport -> ${message.transport} (guide)`);
        updateMcpStatus();
        postGuideState(panel);
      }
    },
  );

  panel.onDidDispose(() => {
    guidePanel = undefined;
  });
}
