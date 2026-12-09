# MAGI セットアップ (MAGI の依存のみ)

MAGI を動かすのに必要なものだけをセットアップする配布用フォルダです。

**含まないもの**: headroom / blender / Tavily / xAI 検索 / plamo-translate /
その他のプラグイン・スキル。MAGI はこれらに依存していません
(依存は `@modelcontextprotocol/sdk` と `zod` のみ)。

## 中身

| ファイル | 対象 | 内容 |
| --- | --- | --- |
| `install.sh` | macOS / Linux / WSL / Git Bash | MAGI + OpenCode 連携のセットアップ |
| `magi-setup.ps1` | Windows PowerShell 5.1 | 同上 (PowerShell 版) |
| `magi-setup.exe` | Windows | 同上 (ダブルクリック可、ps2exe 製・未署名) |
| `magi.vsix` | VS Code | MAGI 拡張機能パッケージ |

## POSIX (install.sh)

リポジトリ内で実行すると、そのチェックアウトを使います。

```bash
./magi-setup/install.sh              # リポジトリのルートから
./install.sh                         # magi-setup フォルダ内から
# オプション: --check --test --with-extension --no-opencode
#             --skip-extension --force-mcp --dir <path>
```

単体で配られた場合 (`install.sh` + `magi.vsix` だけ) は、カレントに
チェックアウトが無ければ `$HOME/.local/share/magi` へ clone します。

## Windows (magi-setup.ps1 / .exe)

```powershell
.\magi-setup.exe
# または
powershell -ExecutionPolicy Bypass -File .\magi-setup.ps1

# オプション
-InstallDir D:\tools\magi   # 配置先 (既定: C:\AI\magi-vscode)
-Check                      # ドライラン
-NoOpenCode                 # MAGI 本体だけ
-SkipExtension              # magi.vsix を入れない
-ForceMcp                   # 既存 mcp.servers.magi を置換
```

## 実行内容 (両スクリプト共通)

1. 前提チェック: Node.js **20+** / npm (clone 時のみ git)
2. MAGI の clone (未チェックアウト時) → `npm install` → `npm run build`
3. `.env.local` をテンプレートから作成 (3席の API キー記入用)
4. OpenCode 連携 (`~/.config/opencode/`):
   - `opencode.jsonc` に `mcp.servers.magi` (stdio) を追加
     - 既存設定はバックアップ → 書込み前に JSON 検証
     - コメント付き / 不正 JSON は触らず snippet を出力
   - `commands/magi` (スラッシュコマンド7種) を配置
   - `skills/magi` (エージェントスキル) を配置
5. `magi.vsix` が隣にあれば VS Code に導入 (`code` CLI がある場合のみ)

## 完了後

1. `.env.local` に MELCHIOR / BALTHASAR / CASPER の API キーを記入
2. OpenCode を再起動 → `magi` MCP サーバが登録されます
3. `/magi-consult` `/magi-review` などを使用
4. MAGI サーバ単体起動:
   `node <InstallDir>/dist/mcp/server.js --transport stdio`
   (HTTP: `--transport http --port 8765`)

## 再ビルド (Windows exe)

```powershell
Import-Module <ps2exe のパス> -Force
Invoke-PS2EXE -inputFile .\magi-setup.ps1 -outputFile .\magi-setup.exe `
  -title 'MAGI Setup' -version '1.0.0'
```

## VSIX の更新

リポジトリのルートで:

```bash
npm run ext:package
cp extension/magi-<version>.vsix magi-setup/magi.vsix
```

ログ: `%LOCALAPPDATA%\magi-setup\logs\`
