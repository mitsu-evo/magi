# MAGI

**3つのLLMアドバイザー、1つの判定。**

優先順位の異なる3つのモデルが並行して審議し、コンサルテーション、代替案、
多角的な監査、あるいは破壊的措置に関する事前投票という、単一の構造化された回答を返します。

**VS Code拡張機能**および**MCPサーバー**（stdio + HTTP）として利用可能で、
いずれも1つのTypeScriptコアを共有しています。

> **クリーンルーム実装について。** 本プロジェクトはゼロから記述されました。
> 他のMAGI実装のコード、プロンプト、ファイルは一切含まれず、
> 一般的なコンセプト（3つのアドバイザー、そのうち1つがストップを保持）のみが共有されています。

## なぜ3つなのか

| パターン | 得られるメリット |
|---|---|
| `review` | 独立したレビュアーは**異なる**盲点を見逃します。3つのシートは、あるモデルが一貫して見落としていた点を捉えます。 |
| `veto` | 非対称リスク：安全な操作を却下するのは安く、破壊的な操作を承認するのは高くつきます。1つのシートが無条件の停止権を持ちます。 |
| `plan` | 正確性ではなく、多様性です。A/B/Cが異なるのは、シートによってトレードオフの重みが異なるためです。 |
| `consult` | 単一の確信ある答えではなく、**シート同士がどこで意見を異にするか**が見えてきます。 |

これは、深い推論や長いコンテキストを扱う作業において、より強力な単一モデルの
代替品には**なりません** — [いつ使用すべきか](#いつ使用すべきか)を参照してください。

## 3つのシート

| シート | 懸念事項 | 既定モデル |
|---|---|---|
| **MELCHIOR-S** | 主張は真か。エビデンス、反証可能性、エッジケース | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | 安全か。有害性、可逆性、**無条件停止** | `hy4-flash` |
| **CASPER-K** | 実用的か。工数、使い勝手、見た目 | `z-ai/glm-5.3-flash` |

シートごとに任意のOpenAI互換エンドポイントとモデルを代用できます。

## 4つのモード

| モード | 何をするか | 用途 |
|---|---|---|
| **consult** | 3つの分析を統合し、不一致点は保持する | 設計上の意思決定、妥当性チェック |
| **plan** | 異なる3つのアプローチをA/B/Cで出す | 実装パスの選定 |
| **review** | 重要度付きの3視点監査 | コード、差分、設計ドキュメント |
| **veto** | 3票の投票。第2シートの却下は確定 | 破壊的操作の直前 |

## 要件

- Node.js **20+**
- 設定する各プロバイダーのAPIキー
- 任意：拡張機能を使う場合は VS Code **1.90+**

## クイックスタート

```bash
git clone <this repo>
cd magi
npm install
npm install --prefix extension
cp .env.local.example .env.local    # APIキーを記入する
npm run build
```

`.env.local` は git 管理外で、決してコミットしてはいけません。

### 費用をかけずに検証する

```bash
npm test            # オフラインテスト 158件
npm run mcp:smoke   # stdio と HTTP での MCP プロトコル確認
```

## レイアウト

| パス | 目的 |
|---|---|
| `src/core/` | トランスポート非依存のエンジン。`vscode` も HTTP も使わない |
| `src/providers/` | OpenAI互換のfetchクライアント |
| `src/mcp/` | ツールレジストリ（`tools.ts`）とトランスポート（`server.ts`） |
| `extension/` | VS Code拡張シェル（コアを直接呼ぶ） |
| `scripts/` | プロトコルスモーク、セキュリティ検査、ベンチマーク、CIゲート |
| `test/` | オフラインのユニット／回帰テスト |

## MCPサーバー（stdio / HTTP）

```bash
# stdio — クライアントから起動される
node dist/mcp/server.js --transport stdio

# HTTP — 常駐して複数クライアントから接続
node dist/mcp/server.js --transport http --port 8765
```

- 既定トランスポートは `stdio`、既定ホストは `127.0.0.1`
- **ループバック以外**へのバインドは `MAGI_MCP_TOKEN` が無い限り拒否される
- HTTPはステートレス：リクエストごとにサーバーとトランスポートを生成する
- `GET /healthz` で死活確認。診断ログは stderr のみに出力する

### ツールリファレンス

| ツール | 引数 | 戻り値 |
|---|---|---|
| `magi_consult` | `topic`, `context?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?` | `{mode, verdict, votes}` |

同じ構造が拡張機能のMarkdown出力にも使われます。

## ハーネス別の導入手順

### VS Code 拡張機能

```bash
npm install --prefix extension
npm run ext:package
code --install-extension extension/magi-system-0.2.0.vsix
```

コマンドは 相談 / 立案 / 審査 / 否決チェック / APIキー設定 / `.env.local` 取り込み /
履歴 / 出力ログ です。キーバインドは `Ctrl+Alt+C`（相談）、`Ctrl+Alt+P`（立案）、
`Ctrl+Alt+R`（審査）に加え、エディタの右クリックメニューとステータスバーから起動できます。
結果はMarkdownタブで開き、履歴にも残ります。

設定は `magi.*` 配下です（`envFile`, `timeoutMs`, `openPreview`,
`saveResultsToWorkspace`, `historyEnabled`, `historyLimit`, `reviewMinSeverity`、
およびシート別の `baseUrl` / `model` / `maxTokens`）。
APIキーはSecretStorageに保存され、`settings.json` には書き込まれません。

拡張機能はコアを直接呼び出すため、**MCPサーバーは不要**です。

### OpenCode

`%USERPROFILE%\.config\opencode\opencode.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "command": "node",
        "args": ["<repo>/dist/mcp/server.js", "--transport", "stdio"],
        "enabled": true
      }
    }
  }
}
```

同梱ランチャーを使う場合は `"command": "<repo>/magi.cmd", "args": []` でも構いません。

共有HTTPインスタンスを使う場合:

```jsonc
{ "magi-http": { "url": "http://127.0.0.1:8765/mcp", "enabled": true } }
```

### Claude Code / Claude Desktop

```json
{
  "mcpServers": {
    "magi": {
      "command": "node",
      "args": ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
    }
  }
}
```

### Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.magi]
command = "node"
args = ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
```

### HTTP専用クライアント

```bash
export MAGI_MCP_TOKEN="十分に長いランダム文字列"   # 非ループバックでは必須
node dist/mcp/server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL:    http://127.0.0.1:8765/mcp
Header: Authorization: Bearer <MAGI_MCP_TOKEN>
```

`Origin` ヘッダを持つリクエスト（＝ブラウザ由来）は拒否されます。同様に、
`Host` がループバックでないリクエストも拒否されます（DNSリバインディング対策）。

## いつ使用すべきか

| 作業 | コストに見合うか |
|---|---|
| コミット・マージ前のコードレビュー | **はい** |
| 取り消せない破壊的操作 | **はい** — ただしその場合のみ |
| 実質的なトレードオフを伴う設計判断 | はい |
| 代替案のブレインストーミング | はい |
| コード自体を書く作業 | いいえ — 単一モデルの高速なループの方が速い |
| 証拠が揃っているデバッグ | いいえ — まずログとテストを使う |
| 単純な質問、誤字修正、機械的リネーム | いいえ |

`consult` は4回のモデル呼び出し（3シート＋統合）、`plan` と `review` は3回です。
**高くつくミスへのゲート**として扱い、既定のツールにはしないでください。

## セキュリティ

本ツールはソースコードを第三者のモデルへ送信するため、制御が重要です。実装済みの内容:

| 制御 | 挙動 |
|---|---|
| vetoのfail-closed | 第2シートが応答不能・解析不能なら `REJECT` |
| JSONのfail-closed | 修復・抽出された出力は `ok` になり得ない。未知の重要度は `high` 扱い |
| 空本文 | 成功として扱わない |
| HTTPS + allowlist | 未知のホストを拒否。リダイレクトも拒否 |
| Host / Origin 検査 | DNSリバインディングとブラウザ由来リクエストを拒否 |
| 入力上限 | 本文2MB、subject 6万 / topic 8千 / context 2万文字 |
| 同時実行 | 4件まで。超過は503 |
| エラー処理 | クライアントには汎用エラー。詳細はマスクしてログへ |
| 機密 | SecretStorage、キー値のマスク、上書き確認 |
| ヘッダ | OpenCode用セッションヘッダは `opencode.ai` 宛のみ |

脅威モデルの全体は [SECURITY.md](SECURITY.md) を参照してください。

## 開発

```bash
npm run build           # コア + dist/mcp
npm test                # オフラインテスト 158件
npm run mcp:smoke       # プロトコル確認（LLM呼び出しなし）
npm run mcp:security    # HTTP認証 / Host / Origin / ボディ上限
npm run compress:bench  # 圧縮のプロファイル（node --expose-gc）
npm run ci:review       # CI用のゲート付き差分レビュー
npm run mcp:live        # 実際のAPI呼び出し（課金あり）
```

コードが守るべき不変条件は [CONTRIBUTING.md](CONTRIBUTING.md)、
変更履歴は [CHANGELOG.md](CHANGELOG.md) を参照してください。

## ライセンス

[MIT](LICENSE)。
