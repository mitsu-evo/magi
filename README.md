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
| 成功判定 | contentの有無 | **空contentは常に失敗**（reasoning-only・length切れを含む） |
| reviewのmax_tokens | reviewのみ2000を別途使用 | ユニット別 `maxTokens` に統一 |
| 非配列のfindings | 文字列等も反復してカウントし得る | 非配列は0件として無視 |
| vetoのfail-open | BALTHASAR失敗時に全体エラー（実質ゲート停止） | **BALTHASARの失敗・応答不正は REJECT（fail-safe否決）**。明示的ABSTAINは尊重 |
| maxTokens | 上限チェックなし | `MODEL_MAX_TOKENS` でクランプ、推論モデルは12000未満をクランプアップ |
| baseUrl | 無検証 | **https必須**（localhostのhttpのみ許可） |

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

## MAGI reviewによるセキュリティ修正 (2026-12)

MAGI審査（overall=critical, 11件）のうち #1/#4/#3/#2 を実装済み:

1. **veto fail-safe** — BALTHASARの呼び出し失敗・応答不正・vote不正は REJECT に倒す
   （fail-open防止）。明示的な ABSTAIN は尊重。他ユニットの失敗は ABSTAIN のまま。
2. **空contentの失敗正規化** — content空（reasoning-only / finish_reason=length を含む）は
   常に例外として単元失敗扱い。解析不能な応答が空の分析や不正voteにならない。
3. **maxTokensクランプ** — `MODEL_MAX_TOKENS`（M/B=16384, CASPER=8192）でクランプ。
   推論モデル(deepseek-v4.1-flash, hy4-flash)は `REASONING_MIN_MAX_TOKENS=12000` 未満を
   クランプアップ（ライブ検証済みの最低予算）。
4. **baseUrlのhttps強制** — `http://` は localhost/127.0.0.1/*.localhost のみ許可。
   workspace設定の差し替えでキー/選択範囲が平文HTTPへ送信されるのを防ぐ。
   進捗表示に実効送信先ホストを表示。

未対応（残課題）: #5 キー出所のUI表示、#6 review失敗のissues化、#7 エラー本文マスキング、
#8〜#11（low）。

## MAGI review残課題の修正 (2026-12, 使い勝手優先)

| # | 修正 | UX配慮 |
|---|---|---|
| #5 | 実効キー出所(`key=SecretStorage / env/.env.local`)をOutputChannelに記録 | 通知なし・ログを見た人だけが確認できる |
| #6 | review: ユニット失敗・応答解析不能を`error`付きで検出し、全成功でない限りoverallを`issues`以上に | 「全Unit失敗なのにok」の誤読を排除。失敗ユニットの表示は従来どおり警告ブロック |
| #7 | HTTPエラー本文をマスク(Bearer/sk-/x-api-key/authorization/28字以上のトークン)してから表示 | 300字に短縮し人間可読な部分は保持 |
| #8 | 選択範囲確認のQuickPickに「外部API(送信先ホスト)に送信されます」をdetail表示 | モーダルではなくQuickPickのdetailで、送信先実測は設定解決後に表示 |
| #9 | setApiKey/importEnvFileで既存キーの上書き時のみモーダル確認 | 新規設定時は確認なし（確認は1回で全選択ユニットを一括） |
| #10 | envFileで`${workspaceFolder}`・相対パス対応。読めないenvFileは「APIキー未設定」ではなく「envFileが読めません」と明示 | 既定の絶対パスは従来どおり動作 |
| #11 | OpenCodeセッションヘッダは`opencode.ai`ホストのみ送信(CASPERには送らない) | 実APIで動作確認済み（CASPER正常応答） |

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
| `MAGI: APIキーを設定` | ユニットを選びInputBox(password) → SecretStorage保存（上書き時のみ確認） |
| `MAGI: .env.local からAPIキーを取り込む` | 既存 `.env.local` からSecretStorageへ移行（元ファイル不変、上書き時のみ確認） |
| `MAGI: 履歴を開く` | 過去の結果を新しい順のQuickPickで再表示（`magi.historyEnabled` 時に記録） |
| `MAGI: 出力ログを表示` | MAGI OutputChannelを開く（キー出所・エラー詳細の確認用） |

## キーバインド / コンテキストメニュー

- `Ctrl+Alt+C` → consult / `Ctrl+Alt+P` → plan / `Ctrl+Alt+R` → review（editorTextFocus時）
- エディタ右クリックに「MAGI」グループ（consult/plan/review/veto）を表示

## ステータスバー

- 左下に `📢 MAGI` を常設。クリックでコマンドメニュー（相談/立案/審査/否決/履歴/キー設定）のQuickPick
- 実行中はタイトルバー右側の進捗に「MAGI: …実行中 (送信先: ホスト一覧)」を表示

## 設定 (settings.json / `magi.*`)

| 設定 | 既定 | 内容 |
|---|---|---|
| `magi.envFile` | `C:\AI\MAGI-System\.env.local` | 共有 .env.local。`${workspaceFolder}` と相対パス対応 |
| `magi.timeoutMs` | `180000` | 1ユニットあたりのAPIタイムアウト(ms)。10秒〜10分 |
| `magi.openPreview` | `false` | 結果を開いた後にMarkdownプレビューを自動表示 |
| `magi.saveResultsToWorkspace` | `false` | 結果をUntitledではなく `<workspace>/.magi/` にファイル保存 |
| `magi.historyEnabled` | `true` | 結果を履歴（グローバルState）に保存 |
| `magi.historyLimit` | `20` | 履歴の最大保持件数（5〜100） |
| `magi.reviewMinSeverity` | `low` | 審査レポートに表示する最低severity（low/medium/high） |
| `magi.<unit>.baseUrl` | (Python版と同一) | ユニット別エンドポイント |
| `magi.<unit>.model` | (Python版と同一) | ユニット別モデル |
| `magi.<unit>.maxTokens` | M/B=`12000` CASPER=`1600` | ユニット別最大出力トークン（モデル上限16384/16384/8192にクランプ） |

APIキーは `magi.<unit>.apiKey` としてSecretStorageに保存（settings.jsonに平文は書かない）。
優先順位: SecretStorage > 環境変数/`.env.local`。実効出所は `MAGI: 出力ログを表示` で確認できる。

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
