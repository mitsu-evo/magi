---
description: MAGI動作確認 — 設定表示とMCP接続の健全性チェック
---

MAGIが正しく動作しているか確認してください。

1. `magi_config` MCPツールを `action: "show"` で実行し、3席の設定を表で提示する
2. 各席について以下を確認して報告する:
   - model / baseUrl / maxTokens / jsonMode
   - APIキーが設定済みか（値は表示しない）
3. 確認結果を「✅ 動作可能」「⚠️ 設定不足」でまとめる
4. 問題がある場合は、原因と対処（.env.local の編集箇所、`npm run mcp:smoke` の実行など）を案内する
5. 秘密情報（APIキーの値）を出力に含めてはいけない

$ARGUMENTS
