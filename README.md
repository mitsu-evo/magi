# magi-vscode (Phase 1: TS core)

OpenCode MCP版 (`C:\AI\magi-mcp\server.py`) のMAGIシステムをVSCode拡張機能化する
プロジェクトの第1段階。**まだ拡張機能ではなく、vscode非依存の純粋TSコア**と
検証基盤のみ（プランA「Native TS Core」のスコープカット開始点）。

## スコープ (Phase 1)

- `src/core/` — vscode APIに一切依存しないコア
  - `json.ts` — `extractFirstJsonObject`（Python `_extract_json` と完全パリティ）
  - `envfile.ts` — `loadEnvFileInto`（Python `_load_env_file` と完全パリティ）
  - `config.ts` — ユニット設定（ENV優先 → `.env.local` 補完、ユニット別 maxTokens）
  - `prompts.ts` — server.py と同一のロール/システムプロンプト
  - `engine.ts` — `magiConsult` / `magiPlan` / `magiReview` / `magiVeto`
    （`Promise.allSettled` でユニット単位の失敗を正規化）
  - `veto.ts` — `normalizeVoteResult` / `vetoDecision`（多数決+BALTHASAR一票否決の純関数）
  - `review.ts` — `aggregateReview`（指摘統合の純関数）
- `src/providers/openaiCompatible.ts` — fetchベースのOpenAI互換チャット
  （OpenCode Go要件の `User-Agent` / `x-opencode-session` ヘッダ、180秒タイムアウト）

## Python版との意図した差異

| 項目 | Python (server.py) | TS core |
|---|---|---|
| 失敗時 | `asyncio.gather` fail-fast で全体がエラー | `allSettled` でユニット単位に正規化、残りは続行 |
| 推論モデル | `max_tokens=1600` でBALTHASAR/MELCHIORのcontentが空になる実バグ | ユニット別 `maxTokens` 設定＋空content時の明示的エラー |
| 成功判定 | contentの有無 | reasoningのみの応答をエラーとして報告 |
| reviewのmax_tokens | reviewのみ2000を別途使用 | ユニット別 `maxTokens` に統一 |
| 非配列のfindings | 文字列等も反復してカウントし得る | 非配列は0件として無視 |

## 使い方

```powershell
npm install
npm run build     # dist/ 生成
npm test          # vitest（オフライン、フェイクfetch）
npm run parity    # Python実装と同一入力で diff（52ケース: extract/envfile/veto/review）
npm run smoke     # 実APIで4機能のライブ検証（SMOKE_REVIEW_ONLY=1 でreview/vetoのみ）
```

### 設定

Python版と同じ `.env.local`（`C:\AI\MAGI-System\.env.local`）を共有:

- `<UNIT>_API_KEY` / `<UNIT>_BASE_URL` / `<UNIT>_MODEL`
- `<UNIT>_MAX_TOKENS`（TS独自。推論モデル向け）

**重要**: `deepseek-v4.1-flash`（MELCHIOR）と `hy4-flash`（BALTHASAR）は**推論モデル**で、
`max_tokens=1600` では推論だけでトークンを使い切り `content` が空になる。
ライブ実行時は `MELCHIOR_MAX_TOKENS=12000` と `BALTHASAR_MAX_TOKENS=12000`
（または `maxTokens` オプションでの上書き）が必須。

## 次のステップ

1. ゴールデン比較（同一入力をPython版とTS版に流し、抽出JSONの構造一致を確認）
2. `vscode.lm.registerTool` によるCopilotエージェント統合
3. MAGI審議の結論どおり、サイドパネル需要の実測と判断

---

# VSCode 拡張機能 (extension/)

コア(`src/`)をesbuildでバンドルした、コマンドパレット先行のVSCode拡張。
**Webviewなし**。審議の結論に基づく設計:

- 出力は**Markdownドキュメント**(エディタタブ)として開く
- 実行中は**ステータスバー**に進捗表示
- APIキーは**SecretStorage**に保存（settings.jsonに平文を書かない）
- エディタ選択範囲は**明示確認の上でだけ**コンテキストに送信（BALTHASAR要件）

## コマンド

| コマンド | 内容 |
|---|---|
| `MAGI: 相談 (consult)` | InputBoxで相談→3ユニット審議→統合結論+各ユニット分析をMarkdown表示 |
| `MAGI: 立案 (plan)` | 目標→プランA/B/CをMarkdown表示 |
| `MAGI: 審査 (review)` | 選択範囲（または入力）を3視点レビュー→severity色分けの指摘一覧。CRITICAL時は警告通知 |
| `MAGI: 否決チェック (veto)` | 破壊的操作の前の多数決ゲート。BALTHASARのREJECTは**モーダルで否決通知** |
| `MAGI: APIキーを設定` | ユニットを選びInputBox(password) → SecretStorage保存 |
| `MAGI: .env.local からAPIキーを取り込む` | 既存 `.env.local` からSecretStorageへ移行（元ファイルは変更しない） |

## 設定 (settings.json)

`magi.envFile`、`magi.<unit>.baseUrl / .model / .maxTokens`（デフォルト値はPython版と同一、
推論モデルのMELCHIOR/BALTHASARのみmaxTokens=12000に調整済み）。

## 開発

```powershell
npm install                  # ルート（コア+テスト）
npm install --prefix extension   # 拡張（esbuild / @types/vscode / vsce）
npm run ext:typecheck        # 拡張の型チェック
npm run ext:build            # esbuildで out/extension.js 生成
npm run test:ext             # 拡張のテスト（vscodeモック + フェイクfetch、オフライン）
npm run test                 # 全テスト（コア35 + 拡張25 = 60）
npm run ext:package          # vsix パッケージング
```

VS Codeでデバッグ: このリポジトリを開き `F5`（`.vscode/launch.json` で Extension Development Host を起動）。
または `code --install-extension extension\magi-system-0.1.0.vsix` で直接インストール。

APIキー未設定でコマンドを実行すると、「MAGI: APIキーを設定」への案内付きエラーが出る。
既定の `magi.envFile`（`C:\AI\MAGI-System\.env.local`）にキーがあればそのまま動作する。
