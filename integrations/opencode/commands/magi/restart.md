---
description: MAGI MCP HTTPサーバーを安全に再起動（PID照合・healthz確認）
---

MAGIのMCP HTTPサーバーを再起動します。引数: $ARGUMENTS（空欄なら既定の `127.0.0.1:8765`）

手順:

1. `~/.config/opencode/opencode.jsonc`（Windowsは `%USERPROFILE%\.config\opencode\opencode.jsonc`）を読み、`mcp.servers.magi-http.url` からホストとポートを取得する（見つからなければ `127.0.0.1:8765`）
2. MAGIリポジトリのルートを特定する。`magi`（stdio）の `command` に含まれる `dist/mcp/server.js` のパスから親リポジトリを求められる。stdio登録が無い場合はユーザーにMAGIリポジトリのパスを確認する
3. 再起動を実行する:
   ```powershell
   node <repo>\scripts\restart-http.mjs --host <host> --port <port>
   ```
   **通常の再起動では `--allow-config-write` を付けない。** 設定変更が必要な場合は
   常駐サーバーを書き込み可能にせず、`scripts/config-write.mjs`（一時サーバー方式）を使う。
   通常実行自体が「MAGIのserver.jsと確認できないプロセスは停止しない」安全弁を持つ。
4. 結果を表で報告する:
   - 旧PID / 新PID
   - URL
   - healthzの結果
   - stderrログ（`~/.magi/logs/magi-http.err.log`）のパス
5. 失敗時はログの末尾を確認し、`dist/mcp/server.js` が存在するか（`npm run build` 済みか）、ポートが別プロセスに使われていないかを案内する。調べるだけなら `--dry-run` を使う。

注意:

- ポート上のプロセスがMAGIの `dist/mcp/server.js` と確認できない限り停止しない
- `--force` やポート番号からの無条件killは使わない
- Windows以外では `powershell` を付けず、`node <repo>/scripts/restart-http.mjs ...` を直接実行する
- stdio接続には影響しない
- `magi-http` が再起動後に自動再接続しない場合は、OpenCodeを `/reload` または再起動する
