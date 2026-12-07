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
  - `engine.ts` — `magiConsult` / `magiPlan`（`Promise.allSettled` でユニット単位の失敗を正規化）
- `src/providers/openaiCompatible.ts` — fetchベースのOpenAI互換チャット
  （OpenCode Go要件の `User-Agent` / `x-opencode-session` ヘッダ、180秒タイムアウト）

`magi_review` / `magi_veto` は次のフェーズで追加する。

## Python版との意図した差異

| 項目 | Python (server.py) | TS core |
|---|---|---|
| 失敗時 | `asyncio.gather` fail-fast で全体がエラー | `allSettled` でユニット単位に正規化、残りは続行 |
| 推論モデル | `max_tokens=1600` でBALTHASARのcontentが空になる実バグ | ユニット別 `maxTokens` 設定＋空content時の明示的エラー |
| 成功判定 | contentの有無 | reasoningのみの応答をエラーとして報告 |

## 使い方

```powershell
npm install
npm run build     # dist/ 生成
npm test          # vitest（オフライン、フェイクfetch）
npm run parity    # Python実装と同一入力で diff（ extract/envfile の14+12ケース ）
npm run smoke     # 実APIで magiPlan + magiConsult のライブ検証
```

### 設定

Python版と同じ `.env.local`（`C:\AI\MAGI-System\.env.local`）を共有:

- `<UNIT>_API_KEY` / `<UNIT>_BASE_URL` / `<UNIT>_MODEL`
- `<UNIT>_MAX_TOKENS`（TS独自。推論モデル向け）

**重要**: BALTHASAR (`hy4-flash`) は推論モデルで、`max_tokens=1600` では推論だけで
トークンを使い切り `content` が空になる。ライブ実行時は
`BALTHASAR_MAX_TOKENS=12000`（または `maxTokens` オプションでの上書き）が必須。

## 次のステップ

1. `magiReview` / `magiVeto`（多数決+一票否決は純関数 `vetoPolicy` として実装）
2. ゴールデン比較（同一入力をPython版とTS版に流し、抽出JSONの構造一致を確認）
3. VSCode拡張シェル（SecretStorage / 設定UI / サイドパネルWebview）
