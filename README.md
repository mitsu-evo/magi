# MAGI for VSCode (magi-vscode)

エヴァンゲリオンのMAGIシステムに着想を得た **3体合議ツール** です。
人格と判断基準の異なる3つのLLMが並列に考え、用途に応じて
「相談」「立案」「審査」「否決」を行います。

> **クリーンルーム実装について**
> 本プロジェクトは他のMAGI実装のコード・プロンプト・ファイルを参照せず、
> 概念のみを参考に新規に書き起こしたものです。人格プロンプト・ツール仕様・
> 戻り値の設計はすべて本プロジェクト独自のものです。単一のリポジトリで完結します。

## 構成物

| 対象 | 入口 | 備考 |
|---|---|---|
| TSコア（vscode非依存） | `src/core/` | 拡張とMCPサーバーが共有 |
| VSCode拡張 | `extension/` | パッケージ配布可 |
| **MCPサーバー（stdio / HTTP）** | `dist/mcp/server.js` | OpenCode等のMCPクライアントから利用 |
| CIゲート | `scripts/review-diff.mjs` | 行数/シークレット/criticalゲート |

## 3席の役割

| 席 | 担当 | 既定モデル |
|---|---|---|
| **MELCHIOR-S** | 検証・論証（主張が成り立つか） | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | 被害・持続性（安全・**単独否決権**） | `hy4-flash` |
| **CASPER-K** | 現場の扱いやすさ（手数・美しさ） | `z-ai/glm-5.3-flash` |

席ごとにモデルを差し替えられます（`magi.<unit>.model` / `MELCHIOR_MODEL` 等）。

## 4つのモード

| モード | 何をする | 使いどころ |
|---|---|---|
| **consult** | 三席の分析を統合し、一致点と割れた点を返す | 設計判断、方針確認 |
| **plan** | 三席が別切り口の案をA/B/Cで出す | 実装方針の選択肢出し |
| **review** | 同じ対象を三視点で査定し重要度つきで統合 | コード・diff・設計のレビュー |
| **veto** | 三席が賛否を投じ、第二席の反対は単独で確定 | 破壊的操作の直前 |

## MCPサーバー（stdio / HTTP）

```powershell
npm install
npm run build

# stdio（クライアントから起動される方式）
node dist\mcp\server.js --transport stdio

# HTTP（常駐・複数クライアントから接続）
node dist\mcp\server.js --transport http --port 8765
```

- 既定は `stdio`、`--host` の既定は `127.0.0.1`
- **ループバック以外にバインドするときは `MAGI_MCP_TOKEN` が必須**（未設定なら起動拒否）
- HTTPはリクエストごとにサーバーとトランスポートを生成するステートレス構成
- `GET /healthz` で死活確認
- stdio時はstdoutをMCPプロトコル専用にし、診断ログはstderrへ

### OpenCode からの利用

`%USERPROFILE%\.config\opencode\opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "command": "C:\\AI\\magi-vscode\\magi.cmd",
        "args": [],
        "enabled": true
      }
    }
  }
}
```

`magi.cmd` は `node "C:\AI\magi-vscode\dist\mcp\server.js" %*` を呼ぶだけの薄いランチャーです。
パスが変わってもクライアント設定は触らずに済みます。HTTPで繋ぐ場合:

```jsonc
{ "magi-http": { "url": "http://127.0.0.1:8765/mcp", "enabled": true } }
```

### ツール仕様

| ツール | 引数 | 戻り値 |
|---|---|---|
| `magi_consult` | `topic`, `context?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?` | `{mode, verdict, votes}` |

同じ構造をVSCode拡張のMarkdown出力でも使っています。

## VSCode拡張

```powershell
npm install --prefix extension
npm run ext:package
code --install-extension extension\magi-system-0.2.0.vsix
```

コマンドは `MAGI: 相談 / 立案 / 審査 / 否決チェック / APIキーを設定 / 履歴 / 出力ログ`。
`Ctrl+Alt+C` / `Ctrl+Alt+P` / `Ctrl+Alt+R`、エディタ右クリック、ステータスバーから起動できます。
結果はMarkdownタブで開き、履歴に残ります。

### 設定（`magi.*`）

| キー | 既定 |
|---|---|
| `magi.envFile` | `C:\AI\magi-vscode\.env.local` |
| `magi.timeoutMs` | 180000 |
| `magi.openPreview` / `magi.saveResultsToWorkspace` | false / false |
| `magi.historyEnabled` / `magi.historyLimit` | true / 20 |
| `magi.reviewMinSeverity` | low |
| `magi.<unit>.baseUrl / model / maxTokens` | 席ごとの既定値 |

APIキーは `magi.<unit>.apiKey` として SecretStorage に保存します
（優先順位: SecretStorage → 環境変数/`.env.local`）。

## ハーネス別の導入手順

MCPサーバーは **stdio** と **HTTP** の両方を提供します。どのクライアントでも
「起動コマンド」か「URL」のどちらかを設定するだけです。

### 共通の準備

```powershell
cd C:\AI\magi-vscode
npm install
npm run build          # dist/mcp/server.js ができる
Copy-Item .env.local.example .env.local   # 初回のみ。APIキーを記入
```

`.env.local` は git 管理外です。キーは `<UNIT>_API_KEY` の形で書きます。
VS Code拡張を使う場合だけ SecretStorage に取り込むと、設定ファイルにキーを
置かずに済みます（`MAGI: .env.local からAPIキーを取り込む`）。

---

### VS Code（拡張機能）

```powershell
npm install --prefix extension
npm run ext:package
code --install-extension extension\magi-system-0.2.0.vsix
```

- コマンドパレットで「MAGI」→ 相談 / 立案 / 審査 / 否決チェック
- `Ctrl+Alt+C` / `Ctrl+Alt+P` / `Ctrl+Alt+R`、エディタ右クリック、ステータスバー `📢 MAGI`
- 結果はMarkdownタブで開き、履歴にも残ります
- 設定は `settings.json` の `magi.*`（`magi.envFile` / `magi.timeoutMs` / `magi.<unit>.*`）

拡張はコアを直接呼ぶので **MCPサーバーを起動する必要はありません**。

---

### OpenCode

`%USERPROFILE%\.config\opencode\opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "command": "C:\\AI\\magi-mcp\\magi.cmd",
        "args": [],
        "enabled": true
      }
    }
  }
}
```

`magi.cmd` は `node "C:\AI\magi-vscode\dist\mcp\server.js" %*` を呼ぶだけの薄い
ラッパーです（パス変更を1箇所に集約）。リポジトリ直下の `magi.cmd` を使う場合は
`"command": "C:\\AI\\magi-vscode\\magi.cmd"` にします。

HTTPで繋ぎたい場合（常駐させて複数プロジェクトから使う）:

```jsonc
{ "magi-http": { "url": "http://127.0.0.1:8765/mcp", "enabled": true } }
```

```powershell
node C:\AI\magi-vscode\dist\mcp\server.js --transport http --port 8765
```

### Claude Code / Claude Desktop

Claude Desktop の `claude_desktop_config.json`、または Claude Code の MCP 設定:

```json
{
  "mcpServers": {
    "magi": {
      "command": "node",
      "args": ["C:\\AI\\magi-vscode\\dist\\mcp\\server.js", "--transport", "stdio"]
    }
  }
}
```

### Codex CLI / その他のMCPクライアント

`codex` の MCP 設定（`~/.codex/config.toml`）:

```toml
[mcp_servers.magi]
command = "node"
args = ["C:\\AI\\magi-vscode\\dist\\mcp\\server.js", "--transport", "stdio"]
```

HTTPだけを話すクライアントなら、サーバーを起動してURLを渡します:

```powershell
$env:MAGI_MCP_TOKEN = "任意の長い文字列"   # 非loopbackで公開する場合のみ必須
node C:\AI\magi-vscode\dist\mcp\server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL: http://127.0.0.1:8765/mcp
ヘッダ: Authorization: Bearer <MAGI_MCP_TOKEN>
```

- `--host` がループバック以外なら **`MAGI_MCP_TOKEN` が無いと起動を拒否**します
- ブラウザからのリクエスト（`Origin` 付き）と、Host がループバックでない
  リクエストは **403** で拒否します（DNSリバインディング対策）
- リクエスト本文は 2MB、同時実行は 4 件まで

### 動作確認

```powershell
npm run mcp:smoke     # stdio + HTTP で tools/list を確認（LLM呼び出しなし・無料）
npm run mcp:security  # HTTP認証・Host/Origin・サイズ上限の確認
npm run mcp:live      # 実際に magi_plan を1回呼ぶ（API課金あり）
```

---

## 安全設計

| 仕組み | 内容 |
|---|---|
| veto fail-safe | 第二席が応答不能・解析不能なら **REJECT** に倒す（fail-open防止） |
| **JSON強制** | `response_format: {type:"json_object"}` を既定で送信（3プロバイダとも受理を実測）＋ 非JSON応答は**1回だけ自動リトライ** |
| **JSON修復** | コードフェンス除去 → 最初の完全なトップレベルオブジェクトのみ採用 → 切り詰めは閉じ補修（`repaired`フラグ付き） |
| **fail-closed妥当性** | 修復・抽出された応答は `ok` になり得ない。指摘があれば必ず `issues` 以上。未知のseverityは `high` 扱い。vetoは修復応答をABSTAIN/REJECTに倒す |
| **スキーマ正規化** | `findings` の欠落・型揺れ・`overall` 欠落を補正し、未定義表示を排除 |
| 自動圧縮 | 60,000文字超のsubjectは45,000文字予算に自動圧縮（見出し・**SECURITY/TODO等の危険コメント**・セキュリティ関連コードを優先保持、省略は正直に明記）。**TypedArrayベースの省メモリ実装**（Naive比メモリ31〜47%削減） |
| 大きな単一行 | minified入力でも予算を超えず、明示的に切り詰め（圧縮の素通りなし） |
| 空本文の失敗化 | 本文が空の応答は成功扱いにしない |
| maxTokensクランプ | 推論モデルは128Kへ、絶対上限は1M |
| https強制 + allowlist | `http://` は loopback のみ、未知ホストは603拒否 |
| リダイレクト禁止 | `redirect: "error"` でhttps降格を防止 |
| Host/Origin検証 | DNS rebinding とブラウザ由来リクエストを拒否 |
| 入力上限 | ボディ2MB、subject 60K / topic 8K / context 20K |
| 同時実行制限 | 4件まで、超過は503 |
| エラー一般化 | クライアントにはコードのみ、詳細はマスクしてログ |
| キー保護 | SecretStorage、既知キー値の直接置換マスク、上書き時のみ確認 |
| ヘッダ最小化 | OpenCode用ヘッダは `opencode.ai` 宛だけに送る |
| MCP HTTP認証 | 非ループバック時はBearerトークン必須 |

## 開発

```powershell
npm run build        # コア + dist/mcp
npm test             # 135 tests (offline, golden fixtures included)
npm run mcp:smoke    # stdio + http のプロトコル検証（LLM呼び出しなし）
npm run mcp:live     # MCP経由で実際に magi_plan を呼ぶ
npm run smoke        # コアを直接叩くライブ検証
npm run ci:review    # gated diff review（CI用）
```

## ライセンス

MIT（`LICENSE`）。本プロジェクトは上流リポジトリのコード・文面を含みません。
