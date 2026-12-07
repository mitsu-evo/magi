import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { DEFAULT_ENV_FILE } from "../../src/core/config.js";
import { loadEnvFileInto } from "../../src/core/envfile.js";
import { UNITS } from "../../src/core/types.js";
import type { UnitConfig, UnitId } from "../../src/core/types.js";
import {
  magiConsult,
  magiPlan,
  magiReview,
  magiVeto,
} from "../../src/core/engine.js";
import { SECRET_KEYS, resolveUnitConfigs } from "./config.js";
import { renderConsult, renderPlan, renderReview, renderVeto } from "./markdown.js";

const UNIT_LABEL: Record<UnitId, string> = {
  MELCHIOR: "MELCHIOR-1 (科学者)",
  BALTHASAR: "BALTHASAR-2 (母)",
  CASPER: "CASPER-3 (実用性)",
};

let secretStorage: vscode.SecretStorage | undefined;
let outputChannel: vscode.OutputChannel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  secretStorage = context.secrets;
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
}

export function deactivate(): void {
  secretStorage = undefined;
  outputChannel = undefined;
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

async function askInput(prompt: string): Promise<string | undefined> {
  return vscode.window.showInputBox({ prompt, ignoreFocusOut: true });
}

async function openMarkdown(content: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({ content, language: "markdown" });
  await vscode.window.showTextDocument(doc, { preview: false });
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
      const r = await magiConsult(configs, topic, context);
      channel.appendLine(`[consult] topic=${topic.length}chars -> synthesis=${String(r.synthesis.summary ?? "").length}chars`);
      return r;
    },
  );
  await openMarkdown(renderConsult(result));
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
      const r = await magiPlan(configs, topic, context);
      channel.appendLine(`[plan] topic=${topic.length}chars -> ${r.plans.length} plans`);
      return r;
    },
  );
  await openMarkdown(renderPlan(result));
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
      const r = await magiReview(configs, subject, focus);
      channel.appendLine(`[review] subject=${subject.length}chars -> ${r.overall} (${r.totalFindings} findings)`);
      return r;
    },
  );
  await openMarkdown(renderReview(result));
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
      const r = await magiVeto(configs, action, context);
      channel.appendLine(`[veto] action=${action.length}chars -> ${r.verdict}`);
      return r;
    },
  );
  await openMarkdown(renderVeto(result));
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
  const envFile = settings().get<string>("envFile") || DEFAULT_ENV_FILE;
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
