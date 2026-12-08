---
description: MAGIのMCPトランスポートを stdio ↔ http で切替（opencode.jsonc編集）
---

OpenCodeからMAGIへの接続方式を切り替えます。対象: $ARGUMENTS（空欄なら現在の状態を表示して選択させる）

手順:

1. `%USERPROFILE%\.config\opencode\opencode.jsonc` を読み、`mcp.servers` 内の `magi`（stdio）と `magi-http`（http）の `disabled` の状態を確認する
2. 切り替え先が **http** の場合:
   - `magi` に `"disabled": true` を設定する
   - `magi-http` から `disabled` を削除する（または `"disabled": false`）
   - 常駐サーバーが起動していない場合は起動コマンドを提示する: `node <repo>/dist/mcp/server.js --transport http --port 8765`
3. 切り替え先が **stdio** の場合:
   - `magi-http` に `"disabled": true` を設定する
   - `magi` から `disabled` を削除する
4. 上記以外のキー・コメント・構成は**一切変更しない**
5. 保存後、ユーザーに `/reload` の実行を案内する（OpenCodeは設定変更をライブ反映する）
6. 切り替え結果を表で報告する（stdio = クライアント起動時に自動spawn / http = 常駐して複数クライアントから接続）

注意:
- `mcp.servers` の他のサーバー（headroom, blender等）には触れない
- `magi-http` は remote 型で URL は `http://127.0.0.1:8765/mcp`
- 編集前に現在の状態をユーザーに提示し、意図しない変更がないか確認する
