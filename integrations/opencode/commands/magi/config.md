---
description: MAGI設定の表示・変更（magi_config MCPツール）
---

`magi_config` MCPツールを呼び出してMAGIの設定を操作してください。

- 何も引数がなければ `action: "show"` で実行し、各席の model / baseUrl / maxTokens / jsonMode / APIキーの有無 を表にして提示する: $ARGUMENTS
- プロファイル一覧なら `action: "profiles"`、特定プロファイルの表示なら `action: "show"` に `profile` を指定する
- 変更を依頼された場合は `action: "set"` で `key`（例: `MELCHIOR_MODEL`, `BALTHASAR_JSON_MODE`, `CASPER_MAX_TOKENS`）と `value` を渡す。`profile` があればそのプロファイル、なければ現在の既定プロファイルへ書かれる。従来の基底設定へ書く場合は `target: "base"` を明示する
- 値を空文字にするとキー削除。`MAGI_PROFILE` を空にするとレガシー設定へ戻る
- APIキーの値は `magi_config` では扱えない（セキュリティ上の制約）。ただし `value:""` による削除は可能で、プロファイルのBASE_URL/API_KEYは対で削除される。キーの変更、プロファイル固有の BASE_URL とキーのペア設定（両方必須）は `.env.local` の直接編集か、VS Code拡張の「MAGI: .env.local からAPIキーを取り込む」で行うよう案内すること
- HTTPトランスポートでは set/reload が既定で無効。`--allow-config-write` 起動時だけ実行できることを案内すること
- set/reload の後は結果を表で示し、必要なら次のアクション（別の席の設定変更など）を提案する
- 秘密情報（APIキーの値）を出力に含めてはいけない
