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

1. VSCode拡張シェル（SecretStorage / 設定UI / コマンドパレット+Markdown出力）
   — MAGI審議の結論により「コマンドパレット先行、サイドパネルは需要実測後に判断」
2. ゴールデン比較（同一入力をPython版とTS版に流し、抽出JSONの構造一致を確認）
3. `vscode.lm.registerTool` によるCopilotエージェント統合
