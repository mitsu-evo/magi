---
description: MAGI設定の表示・変更（magi_config MCPツール + 一時サーバー方式）
---

`magi_config` MCPツールを呼び出してMAGIの設定を操作してください。

- 何も引数がなければ `action: "show"` で実行し、各席の model / baseUrl / maxTokens / jsonMode / APIキーの有無 を表にして提示する: $ARGUMENTS
- プロファイル一覧なら `action: "profiles"`、特定プロファイルの表示なら `action: "show"` に `profile` を指定する
- **設定変更は `.env.local` を手で編集しない。** 常駐HTTPサーバーは書き込み無効のままにし、
  必要時だけ一時サーバーを起動する `scripts/config-write.mjs` を使う:
  ```powershell
  node <repo>\scripts\config-write.mjs --key MAGI_PROFILE --value balanced
  node <repo>\scripts\config-write.mjs --key MELCHIOR_MODEL --value deepseek-v4.1-flash --profile balanced
  node <repo>\scripts\config-write.mjs --key CASPER_MAX_TOKENS --delete
  ```
  一時サーバーは `127.0.0.1` の空きポートで `--allow-config-write` 付きで起動し、
  `magi_config set` → `reload` → `show` の後に必ず停止する。書き込み可能な常駐サーバーは残さない。
- 変更できるのは **非機密キー**（`MAGI_PROFILE`, `<UNIT>_MODEL`, `<UNIT>_MAX_TOKENS`,
  `<UNIT>_JSON_MODE`）のみ。`<UNIT>_BASE_URL` と `<UNIT>_API_KEY` はこの経路では扱わない。
- APIキーの**値**は `magi_config` では扱えない（セキュリティ上の制約）。
  キーの変更・プロファイル固有の `BASE_URL` + `API_KEY` ペア設定（両方必須）は、
  VS Code拡張の **「MAGI: .env.local からAPIキーを取り込む」**（SecretStorage）を使う。
  `.env.local` の直接編集は最終手段とし、通常のプロファイル変更には使わない。
- `--target` は `<UNIT>_*` 用。`MAGI_PROFILE` には付けない（グローバル設定）。
- set/reload の後は結果を表で示し、必要なら次のアクション（別の席の設定変更など）を提案する。
- 秘密情報（APIキーの値）を出力に含めてはいけない。

補足: 既存の常駐HTTPサーバーで `magi_config set` を直接呼ぶと
`config writes are disabled on this transport` で拒否される。これは仕様であり、
`--allow-config-write` を常駐サーバーに付ける運用はしない。設定反映は一時サーバー方式か、
stdio接続（`magi_config {action:"set", ...}`）で行う。
