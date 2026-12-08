---
description: MAGI設定の表示・変更（magi_config MCPツール）
---

`magi_config` MCPツールを呼び出してMAGIの設定を操作してください。

- 何も引数がなければ `action: "show"` で実行し、各席の model / baseUrl / maxTokens / jsonMode / APIキーの有無 を表にして提示する: $ARGUMENTS
- 変更を依頼された場合は `action: "set"` で `key`（例: `MELCHIOR_MODEL`, `BALTHASAR_JSON_MODE`, `CASPER_MAX_TOKENS`）と `value` を渡して実行し、変更結果を提示する
- APIキーは `magi_config` では扱えない（セキュリティ上の制約）。キーの変更は `.env.local` の直接編集か、VS Code拡張の「MAGI: .env.local からAPIキーを取り込む」で行うよう案内すること
- set/reload の後は結果を表で示し、必要なら次のアクション（別の席の設定変更など）を提案する
- 秘密情報（APIキーの値）を出力に含めてはいけない
