import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface TestState {
  settings: Record<string, unknown>;
  secretsMap: Record<string, string | undefined>;
  secretsAvailable: boolean;
  inputAnswer: string | undefined;
  quickPickAnswer: unknown;
  activeEditor: unknown;
  selectionText: string | null;
  registered: Record<string, () => Promise<void>>;
  openedDocs: Array<{ content: string; language: string }>;
  errors: Array<{ message: string; options: unknown }>;
  warnings: Array<{ message: string; options: unknown }>;
  infos: Array<{ message: string }>;
  progressTitles: string[];
  warningAnswer: string | undefined;
  logLines: string[];
  execCommands: Array<{ id: string; args: unknown[] }>;
  workspaceFolders: Array<{ uri: { fsPath: string } }>;
  globalStateMap: Record<string, unknown>;
  panels: Array<{ viewId: string; title: string; html: string; messages: unknown[] }>;
  clipboardText: string | undefined;
  writtenFiles: Array<{ path: string; content: string }>;
  saveDialogAnswer: { fsPath: string } | undefined;
  openedExternals: unknown[];
  viewProviders: Record<string, unknown>;
}

const state: TestState = vi.hoisted(() => ({
  settings: {},
  secretsMap: {},
  secretsAvailable: true,
  inputAnswer: undefined,
  quickPickAnswer: undefined,
  activeEditor: undefined,
  selectionText: null,
  registered: {},
  openedDocs: [],
  errors: [],
  warnings: [],
  infos: [],
  progressTitles: [],
  warningAnswer: undefined,
  logLines: [],
  execCommands: [] as Array<{ id: string; args: unknown[] }>,
  workspaceFolders: [] as Array<{ uri: { fsPath: string } }>,
  globalStateMap: {} as Record<string, unknown>,
  panels: [] as Array<{ viewId: string; title: string; html: string; messages: unknown[] }>,
  clipboardText: undefined,
  writtenFiles: [] as Array<{ path: string; content: string }>,
  saveDialogAnswer: undefined,
  openedExternals: [] as unknown[],
  viewProviders: {} as Record<string, unknown>,
}));

vi.mock("vscode", () => {
  const statusBarItems: Array<Record<string, unknown>> = [];
  return {
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
  Uri: {
    file: (fsPath: string) => ({ fsPath, scheme: "file", path: fsPath, authority: "", toString: () => `file:///${fsPath}` }),
    parse: (value: string) => {
      const url = new URL(value);
      return { fsPath: "", path: url.pathname, scheme: url.protocol.replace(":", ""), authority: url.hostname };
    },
  },
  env: {
    clipboard: {
      writeText: async (text: string) => {
        state.clipboardText = text;
      },
    },
    openExternal: async (uri: unknown) => {
      state.openedExternals.push(uri);
    },
  },
  window: {
    get activeTextEditor() {
      return state.activeEditor;
    },
    createOutputChannel: () => ({
      appendLine: (line: string) => state.logLines.push(line),
      show: () => {},
    }),
      showInputBox: async () => state.inputAnswer,
      showQuickPick: async () => state.quickPickAnswer,
      showTextDocument: async () => ({}),
      showErrorMessage: async (message: string, options?: unknown) => {
        state.errors.push({ message, options });
        return undefined;
      },
      showWarningMessage: async (message: string, options?: unknown) => {
        state.warnings.push({ message, options });
        return state.warningAnswer;
      },
      showInformationMessage: async (message: string) => {
        state.infos.push({ message });
        return undefined;
      },
      createStatusBarItem: (alignment: unknown, priority: number) => {
        const item = { alignment, priority, text: "", tooltip: "", command: "", shown: false };
        statusBarItems.push(item);
        return {
          get text() {
            return item.text;
          },
          set text(value: string) {
            item.text = value;
          },
          set tooltip(value: string) {
            item.tooltip = value;
          },
          set command(value: string) {
            item.command = value;
          },
          show: () => {
            item.shown = true;
          },
          dispose: () => {},
        };
      },
      withProgress: async (options: { title: string }, task: (p: unknown) => Promise<unknown>) => {
        state.progressTitles.push(options.title);
        return task({ report: () => {} });
      },
      registerWebviewViewProvider: (viewId: string, provider: { resolveWebviewView: unknown }) => {
        state.viewProviders[viewId] = provider;
        return { dispose: () => {} };
      },
      createWebviewPanel: (viewId: string, title: string) => {        const panel = {
          viewId,
          title,
          get html() {
            return panel.webview.html;
          },
          set html(value: string) {
            panel.webview.html = value;
          },
          disposed: false,
          dispose() {
            panel.disposed = true;
            panel.disposeHandler?.();
          },
          reveal() {},
          messageHandler: undefined as ((message: unknown) => Promise<void> | void) | undefined,
          disposeHandler: undefined as (() => void) | undefined,
          webview: {
            html: "",
            postMessage: async (message: unknown) => {
              state.panels[state.panels.length - 1]!.messages.push(message);
              return true;
            },
            onDidReceiveMessage(cb: (message: unknown) => Promise<void> | void) {
              panel.messageHandler = cb;
              return { dispose: () => {} } as never;
            },
          },
          onDidDispose(cb: () => void) {
            panel.disposeHandler = cb;
            return { dispose: () => {} } as never;
          },
        };
        state.panels.push(panel);
        return panel;
      },
      showSaveDialog: async () => state.saveDialogAnswer ?? undefined,
    },
    workspace: {
      get workspaceFolders() {
        return state.workspaceFolders;
      },
      getConfiguration: () => ({
        get: <T>(section: string) => state.settings[section] as T,
      }),
      fs: {
        writeFile: async (uri: { fsPath: string }, content: Buffer) => {
          state.writtenFiles.push({ path: uri.fsPath, content: content.toString("utf-8") });
        },
      },
      openTextDocument: async (options: { content: string; language: string } | string) => {
        if (typeof options === "string") {
          state.openedDocs.push({ content: `file:${options}`, language: "file" });
        } else {
          state.openedDocs.push(options);
        }
        return { uri: { toString: () => "file:///x" } };
      },
    },
    commands: {
      registerCommand: (id: string, callback: () => Promise<void>) => {
        state.registered[id] = callback;
        return { dispose: () => {} };
      },
      executeCommand: async (id: string, ...args: unknown[]) => {
        state.execCommands.push({ id, args });
        return undefined;
      },
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { Window: 1, Notification: 2 },
  };
});

import { activate, deactivate } from "../src/extension.js";
import { chatResponse, stubFetch } from "../../test/helpers.js";

const MISSING_ENV_FILE = "Z:/definitely/missing/.env.local";

function activateExtension() {
  activate({
    subscriptions: [] as unknown[],
    secrets: {
      get: async (key: string) => (state.secretsAvailable ? state.secretsMap[key] : undefined),
      store: async (key: string, value: string) => {
        state.secretsMap[key] = value;
      },
    },
    globalState: {
      get: (key: string) => state.globalStateMap[key],
      update: async (key: string, value: unknown) => {
        state.globalStateMap[key] = value;
      },
    },
  } as never);
}

beforeEach(() => {
  // Dispose panels from the previous test so extension-side singletons reset.
  for (const panel of state.panels) {
    panel.dispose();
  }
  state.settings = { envFile: MISSING_ENV_FILE };
  state.secretsMap = {};
  state.secretsAvailable = true;
  state.inputAnswer = undefined;
  state.quickPickAnswer = undefined;
  state.activeEditor = undefined;
  state.selectionText = null;
  state.openedDocs = [];
  state.errors = [];
  state.warnings = [];
  state.infos = [];
  state.progressTitles = [];
  state.warningAnswer = undefined;
  state.logLines = [];
  state.execCommands = [];
  state.workspaceFolders = [];
  state.globalStateMap = {};
  state.panels = [];
  state.clipboardText = undefined;
  state.writtenFiles = [];
  state.saveDialogAnswer = undefined;
  state.openedExternals = [];
  state.viewProviders = {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("activate", () => {
  it("registers all commands (palette + internal)", () => {
    activateExtension();
    expect(Object.keys(state.registered).sort()).toEqual(
      [
        "magi.consult",
        "magi.importEnvFile",
        "magi.menu",
        "magi.mcp.copyConfig",
        "magi.mcp.guide",
        "magi.mcp.startServer",
        "magi.mcp.stopServer",
        "magi.mcp.restartServer",
        "magi.mcp.toggleTransport",
        "magi.installSkill",
        "magi.openHistory",
        "magi.openLive",
        "magi.plan",
        "magi.review",
        "magi.setApiKey",
        "magi.settings",
        "magi.showOutput",
        "magi.veto",
      ].sort(),
    );
  });
});

describe("magi.plan command", () => {
  it("runs the 3 units, opens a Markdown document with the plans", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.inputAnswer = "目標テスト";
    const { calls } = stubFetch(() =>
      chatResponse({ plan_name: "コマンドパレット先行", summary: "要点", effort: "low" }),
    );

    await state.registered["magi.plan"]!();

    expect(calls).toHaveLength(3);
    expect(state.progressTitles[0]).toMatch(/MAGI: 3ユニットがプランを作成中.*送信先/);
    expect(state.panels).toHaveLength(1);
    expect(state.panels[0]!.viewId).toBe("magi.result");
    const history = state.globalStateMap["magi.history"] as Array<{ markdown: string }>;
    expect(history[0]!.markdown).toContain("# MAGI Plan（立案）");
    expect(history[0]!.markdown).toContain("## プランA — コマンドパレット先行 (MELCHIOR-1 (科学者))");
    expect(history[0]!.markdown).toContain("**工数**: `low`");
    expect(state.panels[0]!.html).toContain("data-command=\"save\"");
    expect(state.panels[0]!.html).toContain("<h1>MAGI Plan（立案）</h1>");
    expect(state.errors).toHaveLength(0);
  });

  it("shows an actionable error and calls nothing when keys are missing", async () => {
    activateExtension();
    state.secretsAvailable = false; // no secrets, no env file keys
    state.inputAnswer = "目標";
    const { fetchMock } = stubFetch(() => chatResponse({}));

    await state.registered["magi.plan"]!();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.errors).toHaveLength(1);
    expect(String(state.errors[0]!.message)).toContain("APIキーが未設定: MELCHIOR, BALTHASAR, CASPER");
    expect(state.openedDocs).toHaveLength(0);
  });

  it("does nothing when the user cancels the input box", async () => {
    activateExtension();
    state.secretsMap = { "magi.melchior.apiKey": "k1" };
    state.inputAnswer = undefined;
    const { fetchMock } = stubFetch(() => chatResponse({}));

    await state.registered["magi.plan"]!();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(state.openedDocs).toHaveLength(0);
  });

  it("attaches the selected text to the context after explicit confirmation", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.selectionText = "選択されたコード";
    state.activeEditor = {
      selection: { isEmpty: false },
      document: { getText: () => state.selectionText },
    };
    state.quickPickAnswer = {
      label: "選択範囲をコンテキストに含める",
      detail: "選択範囲 (24 文字) は外部APIに送信されます",
    };
    state.inputAnswer = "このコードの改善案";
    const { calls } = stubFetch(() => chatResponse({ summary: "ok" }));

    await state.registered["magi.consult"]!();

    expect(calls).toHaveLength(4); // 3 units + CASPER synthesis
    for (const call of calls.slice(0, 3)) {
      const body = JSON.parse(String(call.init.body));
      expect(body.messages[1].content).toContain("選択されたコード");
    }
  });

  it("sends an empty context when the user declines the selection", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.selectionText = "選択されたコード";
    state.activeEditor = {
      selection: { isEmpty: false },
      document: { getText: () => state.selectionText },
    };
    state.quickPickAnswer = { label: "含めない（コンテキストなしで実行）" };
    state.inputAnswer = "相談";
    const { calls } = stubFetch(() => chatResponse({ summary: "ok" }));

    await state.registered["magi.consult"]!();

    expect(calls).toHaveLength(4); // 3 units + CASPER synthesis
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.messages[1].content).not.toContain("選択されたコード");
    expect(body.messages[1].content).toContain("(なし)");
  });
});

describe("magi.veto command", () => {
  it("shows a modal warning when BALTHASAR vetoes", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.inputAnswer = "危険な操作";
    stubFetch((_call, index) =>
      chatResponse(
        [
          { vote: "APPROVE", reason: "ok" },
          { vote: "REJECT", reason: "不可逆" },
          { vote: "APPROVE", reason: "問題なし" },
        ][index],
      ),
    );

    await state.registered["magi.veto"]!();

    expect(state.panels).toHaveLength(1);
    expect((state.globalStateMap["magi.history"] as Array<{ markdown: string }>)[0]!.markdown).toContain(
      "## 判定: 🚫 **否決**",
    );
    expect(state.warnings).toHaveLength(1);
    expect(String(state.warnings[0]!.message)).toContain("MAGI否決");
    expect(state.warnings[0]!.options).toMatchObject({ modal: true });
    expect(String(JSON.stringify(state.warnings[0]!.options))).toContain("不可逆");
  });

  it("shows no modal on APPROVE", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.inputAnswer = "無害な操作";
    stubFetch(() => chatResponse({ vote: "APPROVE", reason: "可逆" }));

    await state.registered["magi.veto"]!();

    expect(state.warnings).toHaveLength(0);
    expect((state.globalStateMap["magi.history"] as Array<{ markdown: string }>)[0]!.markdown).toContain(
      "## 判定: ✅ **承認**",
    );
  });
});

describe("magi.review command", () => {
  it("reviews the selection and warns on critical", async () => {
    activateExtension();
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.selectionText = "const x = 1;";
    state.activeEditor = {
      selection: { isEmpty: false },
      document: { getText: () => state.selectionText },
    };
    state.inputAnswer = "安全性"; // used as `focus`
    stubFetch((_call, index) =>
      chatResponse(
        [
          { findings: [{ severity: "high", title: "t" }], overall: "critical" },
          { findings: [], overall: "ok" },
          { findings: [], overall: "ok" },
        ][index],
      ),
    );

    await state.registered["magi.review"]!();

    expect(state.panels).toHaveLength(1);
    expect((state.globalStateMap["magi.history"] as Array<{ markdown: string }>)[0]!.markdown).toContain(
      "🚨 **CRITICAL**（指摘 1件）",
    );
    expect(state.warnings).toHaveLength(1);
    expect(String(state.warnings[0]!.message)).toContain("CRITICAL");
  });
});

describe("magi.setApiKey command", () => {
  it("stores the key into SecretStorage under the unit's key", async () => {
    activateExtension();
    state.quickPickAnswer = { label: "MELCHIOR-1 (科学者)", unit: "MELCHIOR" };
    state.inputAnswer = "sk-test-123";

    await state.registered["magi.setApiKey"]!();

    expect(state.secretsMap["magi.melchior.apiKey"]).toBe("sk-test-123");
    expect(state.infos[0]!.message).toContain("保存しました");
  });

  it("aborts silently when no key is typed", async () => {
    activateExtension();
    state.quickPickAnswer = { label: "MELCHIOR-1 (科学者)", unit: "MELCHIOR" };
    state.inputAnswer = undefined;

    await state.registered["magi.setApiKey"]!();

    expect(state.secretsMap["magi.melchior.apiKey"]).toBeUndefined();
  });

  it("asks before overwriting an existing key (finding #9)", async () => {
    activateExtension();
    state.secretsMap = { "magi.melchior.apiKey": "old-key" };
    state.quickPickAnswer = { label: "MELCHIOR-1 (科学者)", unit: "MELCHIOR" };
    state.inputAnswer = "new-key";
    state.warningAnswer = undefined; // user declines the overwrite

    await state.registered["magi.setApiKey"]!();

    expect(state.warnings).toHaveLength(1);
    expect(String(state.warnings[0]!.message)).toContain("既に登録されています");
    expect(state.secretsMap["magi.melchior.apiKey"]).toBe("old-key"); // unchanged
  });

  it("overwrites after explicit confirmation", async () => {
    activateExtension();
    state.secretsMap = { "magi.melchior.apiKey": "old-key" };
    state.quickPickAnswer = { label: "MELCHIOR-1 (科学者)", unit: "MELCHIOR" };
    state.inputAnswer = "new-key";
    state.warningAnswer = "上書きする";

    await state.registered["magi.setApiKey"]!();

    expect(state.secretsMap["magi.melchior.apiKey"]).toBe("new-key");
  });
});

describe("magi.importEnvFile command", () => {
  it("imports keys from the configured env file into SecretStorage", async () => {
    activateExtension();
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `magi-import-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_API_KEY=env-k1\nCASPER_API_KEY=env-k3\n", "utf-8");
    state.settings = { envFile: file };
    state.quickPickAnswer = [
      { label: "MELCHIOR-1 (科学者)", detail: "", unit: "MELCHIOR" },
    ];

    try {
      await state.registered["magi.importEnvFile"]!();
      expect(state.secretsMap["magi.melchior.apiKey"]).toBe("env-k1");
      expect(state.secretsMap["magi.casper.apiKey"]).toBeUndefined(); // not selected
      expect(state.infos[0]!.message).toContain("1 ユニット");
    } finally {
      fs.unlinkSync(file);
    }
  });

  it("asks before overwriting an existing key during import (finding #5/#9)", async () => {
    activateExtension();
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const file = path.join(os.tmpdir(), `magi-import-conflict-${Date.now()}.env`);
    fs.writeFileSync(file, "MELCHIOR_API_KEY=env-k1\n", "utf-8");
    state.settings = { envFile: file };
    state.secretsMap = { "magi.melchior.apiKey": "secret-old" };
    state.quickPickAnswer = [{ label: "MELCHIOR-1 (科学者)", detail: "", unit: "MELCHIOR" }];
    state.warningAnswer = undefined; // decline

    try {
      await state.registered["magi.importEnvFile"]!();
      expect(state.warnings).toHaveLength(1);
      expect(String(state.warnings[0]!.message)).toContain("既に登録済み");
      expect(state.secretsMap["magi.melchior.apiKey"]).toBe("secret-old"); // unchanged
      expect(state.infos).toHaveLength(0);
    } finally {
      fs.unlinkSync(file);
    }
  });
});

describe("magi.openHistory command", () => {
  const allKeys = {
    "magi.melchior.apiKey": "k1",
    "magi.balthasar.apiKey": "k2",
    "magi.casper.apiKey": "k3",
  };

  it("records plan results into history and reopens them", async () => {
    activateExtension();
    state.secretsMap = { ...allKeys };
    state.inputAnswer = "目標テスト";
    stubFetch(() => chatResponse({ plan_name: "P", summary: "s" }));

    await state.registered["magi.plan"]!();

    const history = state.globalStateMap["magi.history"] as Array<{ mode: string; markdown: string }>;
    expect(history).toHaveLength(1);
    expect(history[0]!.mode).toBe("plan");
    expect(history[0]!.markdown).toContain("# MAGI Plan（立案）");

    state.quickPickAnswer = {
      label: "$(history) plan — 目標テスト",
      detail: "",
      entry: history[0],
    };
    await state.registered["magi.openHistory"]!();
    expect(state.panels).toHaveLength(1);
    expect(state.panels[0]!.viewId).toBe("magi.result");
    expect(state.panels[0]!.html).toContain("<h1>MAGI Plan（立案）</h1>");
  });

  it("shows an info message when history is empty", async () => {
    activateExtension();
    await state.registered["magi.openHistory"]!();
    expect(state.infos[0]!.message).toContain("履歴はまだありません");
  });
});

describe("default named profile", () => {
  it("uses MAGI_PROFILE when a command starts a deliberation", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const file = nodePath.join(os.tmpdir(), `magi-ext-default-profile-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      [
        "MAGI_PROFILES=flash,frontier",
        "MAGI_PROFILE=frontier",
        "MELCHIOR_API_KEY=k1",
        "BALTHASAR_API_KEY=k2",
        "CASPER_API_KEY=k3",
        "MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=frontier-m",
        "MAGI_PROFILE_FRONTIER_BALTHASAR_MODEL=frontier-b",
        "MAGI_PROFILE_FRONTIER_CASPER_MODEL=frontier-c",
        "",
      ].join("\n"),
      "utf-8",
    );
    try {
      state.settings = { envFile: file };
      activateExtension();
      state.inputAnswer = "目標";
      const { calls } = stubFetch(() => chatResponse({ plan_name: "P", summary: "s" }));
      await state.registered["magi.plan"]!();
      const models = calls.map((call) => JSON.parse(String(call.init.body)).model);
      expect(models).toEqual(["frontier-m", "frontier-b", "frontier-c"]);
    } finally {
      fs.unlinkSync(file);
    }
  });
});

describe("sidebar live view", () => {
  it("runs whitelisted commands from webview buttons and rejects others", async () => {
    activateExtension();
    const provider = state.viewProviders["magi.live"] as {
      resolveWebviewView: (view: unknown) => Promise<void> | void;
    };
    const messageHandler = { fn: undefined as ((message: unknown) => Promise<void> | void) | undefined };
    provider.resolveWebviewView({
      visible: true,
      webview: {
        options: {},
        html: "",
        postMessage: async () => true,
        onDidReceiveMessage(cb: (message: unknown) => Promise<void> | void) {
          messageHandler.fn = cb;
          return { dispose: () => {} } as never;
        },
      },
      onDidDispose: () => ({ dispose: () => {} }) as never,
      onDidChangeVisibility: () => ({ dispose: () => {} }) as never,
      show: () => {},
    });

    expect(messageHandler.fn).toBeDefined();
    await messageHandler.fn!({ command: "run", id: "magi.showOutput" });
    expect(state.execCommands).toContainEqual({ id: "magi.showOutput", args: [] });

    const before = state.execCommands.length;
    await messageHandler.fn!({ command: "run", id: "workbench.action.terminal.new" });
    expect(state.execCommands).toHaveLength(before);
  });

  it("runs with the profile selected in the window", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const file = nodePath.join(os.tmpdir(), `magi-ext-sidebar-profile-${Date.now()}.env`);
    fs.writeFileSync(
      file,
      [
        "MAGI_PROFILES=flash,frontier",
        "MAGI_PROFILE=flash",
        "MELCHIOR_API_KEY=k1",
        "BALTHASAR_API_KEY=k2",
        "CASPER_API_KEY=k3",
        "MAGI_PROFILE_FRONTIER_MELCHIOR_MODEL=side-m",
        "MAGI_PROFILE_FRONTIER_BALTHASAR_MODEL=side-b",
        "MAGI_PROFILE_FRONTIER_CASPER_MODEL=side-c",
        "",
      ].join("\n"),
      "utf-8",
    );
    try {
      state.settings = { envFile: file };
      activateExtension();
      const provider = state.viewProviders["magi.live"] as {
        resolveWebviewView: (view: unknown) => Promise<void> | void;
      };
      const messageHandler = {
        fn: undefined as ((message: unknown) => Promise<void> | void) | undefined,
      };
      provider.resolveWebviewView({
        visible: true,
        webview: {
          options: {},
          html: "",
          postMessage: async () => true,
          onDidReceiveMessage(cb: (message: unknown) => Promise<void> | void) {
            messageHandler.fn = cb;
            return { dispose: () => {} } as never;
          },
        },
        onDidDispose: () => ({ dispose: () => {} }) as never,
        onDidChangeVisibility: () => ({ dispose: () => {} }) as never,
        show: () => {},
      });
      const { calls } = stubFetch((call) =>
        String(call.url).endsWith("/models")
          ? new Response(JSON.stringify({ data: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : chatResponse({
              analysis: "a",
              summary: "s",
              agreed: [],
              disagreed: [],
              recommendation: "",
              overall: "ok",
              findings: [],
            }),
      );
      await messageHandler.fn!({ command: "defaults", profile: "frontier" });
      await messageHandler.fn!({
        command: "submit",
        topic: "プロファイル選択テスト",
        mode: "consult",
        profile: "frontier",
        participants: ["MELCHIOR", "BALTHASAR", "CASPER"],
      });
      const models = calls
        .filter((call) => String(call.url).includes("/chat/completions"))
        .map((call) => JSON.parse(String(call.init.body)).model);
      expect(models.slice(0, 3)).toEqual(["side-m", "side-b", "side-c"]);
    } finally {
      fs.unlinkSync(file);
    }
  });
});

describe("output options", () => {
  const allKeys = {
    "magi.melchior.apiKey": "k1",
    "magi.balthasar.apiKey": "k2",
    "magi.casper.apiKey": "k3",
  };

  it("saves the result as a workspace file when saveResultsToWorkspace is on", async () => {
    const fs = await import("node:fs");
    const fsp = await import("node:fs/promises");
    const os = await import("node:os");
    const nodePath = await import("node:path");
    const wsDir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "magi-ws-"));
    activateExtension();
    state.secretsMap = { ...allKeys };
    state.workspaceFolders = [{ uri: { fsPath: wsDir } }];
    state.settings = { envFile: MISSING_ENV_FILE, saveResultsToWorkspace: true };
    state.inputAnswer = "目標";
    stubFetch(() => chatResponse({ plan_name: "P", summary: "s" }));

    try {
      await state.registered["magi.plan"]!();
      expect(state.panels).toHaveLength(1);
      const files = await fsp.readdir(nodePath.join(wsDir, ".magi"));
      expect(files.length).toBe(1);
      expect(files[0]).toMatch(/-plan\.md$/);
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
    }
  });

  it("opens the result panel with a toolbar and posts toolbar commands", async () => {
    activateExtension();
    state.secretsMap = { ...allKeys };
    state.settings = { envFile: MISSING_ENV_FILE };
    state.inputAnswer = "目標";
    stubFetch(() => chatResponse({ plan_name: "P", summary: "s" }));

    await state.registered["magi.plan"]!();

    expect(state.panels).toHaveLength(1);
    const html = state.panels[0]!.html;
    expect(html).toContain("data-command=\"save\"");
    expect(html).toContain("data-command=\"copy\"");
    expect(html).toContain("data-command=\"close\"");
    expect(html).toContain("<h2>プランA");
    expect(state.clipboardText).toBeUndefined();

    await state.panels[0]!.messageHandler!({ command: "copy" });
    expect(state.clipboardText).toContain("# MAGI Plan（立案）");
  });
});

describe("status bar", () => {
  it("is created, shown and wired to the magi.menu command", async () => {
    activateExtension();
    state.quickPickAnswer = { label: "$(comment-discussion) 相談 (consult)", command: "magi.consult" };
    state.inputAnswer = undefined;

    await state.registered["magi.menu"]!();

    expect(state.execCommands.some((e) => e.id === "magi.consult")).toBe(true);
  });
});

describe("deactivate", () => {
  it("clears the secret storage reference", () => {
    activateExtension();
    deactivate();
    // after deactivate, commands that need secrets report a configuration error
    state.secretsMap = {
      "magi.melchior.apiKey": "k1",
      "magi.balthasar.apiKey": "k2",
      "magi.casper.apiKey": "k3",
    };
    state.inputAnswer = "x";
    stubFetch(() => chatResponse({}));
    return state.registered["magi.plan"]!().then(() => {
      expect(state.errors).toHaveLength(1);
      expect(String(state.errors[0]!.message)).toContain("APIキーが未設定");
    });
  });
});
