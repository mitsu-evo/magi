import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import * as vscode from "vscode";
import { defaultEnvFile } from "../../src/core/config.js";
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
import { SECRET_KEYS, resolveUnitConfigs } from "./config.js";
import { renderConsult, renderPlan, renderReview, renderVeto } from "./markdown.js";
import { applyNonce, buildGuideHtml } from "./guide-webview.js";
import type { GuideSnippet } from "./guide-webview.js";
import { buildResultHtml } from "./result-webview.js";
import { buildLiveHtml } from "./live-webview.js";
import { live } from "../../src/core/live.js";
import type { LiveMode, LiveRun } from "../../src/core/live.js";
import type { MagiCallOptions } from "../../src/core/engine.js";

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
  register("magi.mcp.copyConfig", () => runCopyConfig());
  register("magi.mcp.guide", () => runGuide());
  register("magi.openLive", async () => {
    await vscode.commands.executeCommand("magi.live.focus");
  });

  // Sidebar live view: deliberation progress, fed by in-process engine
  // callbacks and by polling the MCP server's GET /live (runs started from
  // other clients, e.g. OpenCode, show up here too).
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      "magi.live",
      {
        resolveWebviewView: (view) => {
          liveView = view;
          view.webview.options = { enableScripts: true };
          view.webview.html = applyNonce(buildLiveHtml(), generateNonce());
          view.webview.onDidReceiveMessage(async (message: { command?: string; id?: string }) => {
            if (message.command === "requestState") {
              postLive();
              return;
            }
            if (message.command === "run" && typeof message.id === "string") {
              // Sidebar buttons can only fire MAGI's own commands — never
              // arbitrary workbench commands from webview content.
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
          });
          view.onDidDispose(() => {
            liveView = undefined;
            stopLivePoller();
          });
          view.onDidChangeVisibility(() => {
            if (view.visible) {
              startLivePoller();
              postLive();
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
          { separator: true, label: "MCPサーバー" },
          { label: "$(arrow-left-right) トランスポートを切替 (stdio ↔ http)", command: "magi.mcp.toggleTransport" },
          { label: "$(play) MCP HTTPサーバーを起動", command: "magi.mcp.startServer" },
          { label: "$(debug-stop) MCP HTTPサーバーを停止", command: "magi.mcp.stopServer" },
          { label: "$(clippy) MCP設定スニペットをコピー", command: "magi.mcp.copyConfig" },
          { label: "$(book) MCP導入ガイドを開く", command: "magi.mcp.guide" },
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

async function resolveConfigs(): Promise<Record<UnitId, UnitConfig>> {
  return resolveUnitConfigs(settings(), secretStorage, {
    log: (line) => outputChannel?.appendLine(line),
    resolvePath: resolveEnvFilePath,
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
// live sidebar view: shared state, polling and engine wiring
// ---------------------------------------------------------------------------

let liveView: vscode.WebviewView | undefined;
let serverLive: LiveRun | null = null;
let lastPostedLive = "";
let livePoller: ReturnType<typeof setInterval> | undefined;

/** Newest of the in-process run and the polled MCP-server run. */
function currentLive(): LiveRun | null {
  const local = live.snapshot();
  const remote = serverLive;
  if (!local) {
    return remote;
  }
  if (!remote) {
    return local;
  }
  return remote.startedAt >= local.startedAt ? remote : local;
}

function postLive(): void {
  const state = currentLive();
  const serialized = JSON.stringify(state);
  if (serialized === lastPostedLive) {
    return;
  }
  lastPostedLive = serialized;
  void liveView?.webview.postMessage({ type: "state", state });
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
      const body = (await res.json()) as LiveRun | { idle: true };
      if (!("idle" in body)) {
        serverLive = body;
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

/** Runs one deliberation while mirroring every unit transition to the live view. */
async function runWithLive<T>(
  mode: LiveMode,
  topic: string,
  configs: Record<UnitId, UnitConfig>,
  call: (opts: MagiCallOptions) => Promise<T>,
  after?: (result: T) => void,
): Promise<T> {
  live.begin(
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
      live.updateUnit(unit, state);
      postLive();
    },
    onSynthesis: (state) => {
      live.setSynthesis(state);
      postLive();
    },
  };
  try {
    const result = await call(opts);
    after?.(result);
    live.finish();
    postLive();
    return result;
  } catch (error) {
    live.finish();
    postLive();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// deliberation commands
// ---------------------------------------------------------------------------

async function runConsult(channel: vscode.OutputChannel): Promise<void> {
  const topic = await askInput("MAGIに相談する内容を入力してください");
  if (!topic) {
    return;
  }
  const configs = await resolveConfigs();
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
  const configs = await resolveConfigs();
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
  const configs = await resolveConfigs();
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
  const configs = await resolveConfigs();
  const context = await askContext(configs);
  const result = await withMagiProgress(
    `MAGI: 3ユニットが採決中... (送信先: ${destinationSummary(configs)})`,
    async () => {
      const r = await runWithLive(
        "veto",
        action.slice(0, 120),
        configs,
        (opts) => magiVeto(configs, action, context, opts),
        (r) => live.setVerdict(r.verdict),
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
  return `http://${host}:${port}/mcp`;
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

/** Kills whatever process is listening on port — detached servers outlive the tracked child. */
function killByPort(port: number): void {
  spawn(
    "powershell",
    ["-NoProfile", "-Command", `Get-NetTCPConnection -LocalPort ${port} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`],
    { stdio: "ignore", windowsHide: true },
  );
}

async function runStartServer(): Promise<void> {
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  const url = mcpUrl();
  if (await isHttpUp(host, port)) {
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
  const logDir = extensionContext?.globalStorageUri.fsPath ?? process.env.TEMP ?? ".";
  fsSync.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, "magi-http.log");
  const logFd = fsSync.openSync(logFile, "a");
  const child = spawn(process.execPath, [serverPath, "--transport", "http", "--host", host, "--port", String(port)], {
    detached: true,
    stdio: ["ignore", "ignore", logFd],
    windowsHide: true,
  });
  child.unref();
  fsSync.closeSync(logFd);
  outputChannel?.appendLine(`[mcp] started (detached) ${url} — log: ${logFile}`);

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

  const copy = await vscode.window.showInformationMessage(
    `MAGI: MCP HTTPサーバーを起動しました (${url})。VS Code を閉じても稼働します。`,
    "URLをコピー",
    "閉じる",
  );
  if (copy === "URLをコピー") {
    await vscode.env.clipboard.writeText(url);
  }
}

async function runStopServer(): Promise<void> {
  const host = settings().get<string>("mcp.host") || "127.0.0.1";
  const port = settings().get<number>("mcp.port") ?? 8765;
  if (mcpProcess) {
    mcpProcess.child.kill();
    mcpProcess = undefined;
    updateMcpStatus();
    outputChannel?.appendLine("[mcp] stopped");
    vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーを停止しました。");
    return;
  }
  if (!(await isHttpUp(host, port))) {
    vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーは起動していません。");
    return;
  }
  killByPort(port);
  let stopped = false;
  for (let i = 0; i < 6 && !stopped; i++) {
    await new Promise((r) => setTimeout(r, 500));
    stopped = !(await isHttpUp(host, port));
  }
  if (!stopped) {
    throw new Error(`ポート ${port} のプロセスを停止できませんでした。タスクマネージャーで node.exe を確認してください。`);
  }
  outputChannel?.appendLine(`[mcp] stopped (port ${port})`);
  vscode.window.showInformationMessage("MAGI: MCP HTTPサーバーを停止しました。");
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
