# MAGI

**3人の助言者、1つの評決。**

[English README is here](README.md)

重視する基準の異なる3つのLLMが並列に考え、1つに整理された答えを返します。
設計の相談、複数案の提示、別視点からの審査、そして取り返しのつかない操作を
実行する前の採決という4つの使い道があります。

**VS Code 拡張機能**としても、**MCP サーバー**（stdio + HTTP）としても使え、
どちらも同じ TypeScript コアを共有しています。

> **クリーンルーム実装。** このプロジェクトはゼロから書き起こしたものです。
> 他の MAGI 実装のコード・プロンプト・ファイルは一切含んでいません。
> 共通しているのは「3人の助言者のうち1人が停止権を持つ」という着想だけです。

## なぜ3人なのか

| 使い道 | 何が良くなるか |
|---|---|
| `review` | 別々のレビュアーは**別々の場所**を見落とします。1つのモデルがいつも見過ごす穴を、残り2つが拾います。 |
| `veto` | リスクが非対称な場面向けです。安全な操作を誤って止めるコストは小さく、危険な操作を通してしまうコストは大きい。1席に無条件の停止権を持たせています。 |
| `plan` | 精度ではなく**幅**を出すためです。各席が何を大事にするかが違うので、A/B/Cが同じ案の言い換えになりません。 |
| `consult` | 自信ありげな1つの答えではなく、**どこで意見が割れているか**が見えます。割れ方そのものが判断材料になります。 |

深い推論や長いコンテキストを要する作業で、より強い単一モデルの代わりになるもの
**ではありません** — [使いどころ](#使いどころ)を参照してください。

## 3つの席

| 席 | 見る観点 | 既定モデル |
|---|---|---|
| **MELCHIOR-S** | それは本当か — 根拠・反証可能性・境界条件 | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | それは安全か — 被害・取り消し可否・**単独否決権** | `hy4-flash` |
| **CASPER-K** | それは回るか — 手間・使い勝手・佇まい | `z-ai/glm-5.3-flash` |

席ごとに、任意の OpenAI 互換エンドポイントとモデルに差し替えられます。

## 4つのモード

| モード | 動作 | 向いている場面 |
|---|---|---|
| **consult** | 3席の分析を統合し、意見が割れた点は残す | 設計判断、方針の妥当性確認 |
| **plan** | 切り口の異なる3案を A / B / C として出す | 実装アプローチの選定 |
| **review** | 同じ対象を3視点で査定し、重要度付きでまとめる | コード、diff、設計書 |
| **veto** | 3席が投票。第2席の反対は単独で確定する | 破壊的な操作の直前 |

## 動作要件

- Node.js **20 以上**
- 使用する各プロバイダの API キー
- 任意：拡張機能を使う場合は VS Code **1.90 以上**

## クイックスタート

```bash
git clone <this repo>
cd magi
npm install
npm install --prefix extension
cp .env.local.example .env.local    # APIキーを記入
npm run build
```

`.env.local` は git 管理外です。コミットしないでください。

### 費用をかけずに動作確認する

```bash
npm test            # オフラインテスト 158件
npm run mcp:smoke   # stdio と HTTP での MCP プロトコル疎通
```

## 構成

| パス | 役割 |
|---|---|
| `src/core/` | トランスポート非依存のエンジン。`vscode` も HTTP も使わない。 |
| `src/providers/` | OpenAI 互換の fetch クライアント。 |
| `src/mcp/` | ツール登録（`tools.ts`）とトランスポート（`server.ts`）。 |
| `extension/` | VS Code 拡張シェル（コアを直接呼ぶ）。 |
| `scripts/` | プロトコル疎通、セキュリティ検査、ベンチマーク、CI ゲート。 |
| `test/` | オフラインのユニット／回帰テスト。 |

## MCP サーバー（stdio / HTTP）

```bash
# stdio — クライアントから子プロセスとして起動される
node dist/mcp/server.js --transport stdio

# HTTP — 常駐させ、複数のクライアントから繋ぐ
node dist/mcp/server.js --transport http --port 8765
```

- 既定トランスポートは `stdio`、既定のバインド先は `127.0.0.1`
- **ループバック以外**へバインドする場合は `MAGI_MCP_TOKEN` が必須（未設定なら起動を拒否）
- HTTP はステートレス：リクエストごとにサーバーとトランスポートを作る
- 死活監視は `GET /healthz`。診断ログはすべて stderr に出る

### ツール一覧

| ツール | 引数 | 戻り値 |
|---|---|---|
| `magi_consult` | `topic`, `context?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?` | `{mode, verdict, votes}` |

拡張機能の Markdown 出力も同じ構造から作られます。

## ハーネスへの導入

### VS Code 拡張機能

```bash
npm install --prefix extension
npm run ext:package
code --install-extension extension/magi-system-0.2.0.vsix
```

コマンド：相談 / 立案 / 審査 / 否決チェック / API キー設定 / `.env.local` 取り込み /
履歴 / 出力ログ。キーバインドは `Ctrl+Alt+C`・`Ctrl+Alt+P`・`Ctrl+Alt+R`、
加えてエディタの右クリックメニューとステータスバーからも呼べます。
結果は Markdown タブで開き、履歴にも残ります。

設定は `magi.*` 配下にあります（`envFile`、`timeoutMs`、`openPreview`、
`saveResultsToWorkspace`、`historyEnabled`、`historyLimit`、`reviewMinSeverity`、
および席ごとの `baseUrl` / `model` / `maxTokens`）。
API キーは SecretStorage に保存され、`settings.json` には書かれません。

拡張機能はコアを直接呼ぶため、**MCP サーバーを別途動かす必要はありません**。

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

同梱のランチャーを使うなら `"command": "<repo>/magi.cmd", "args": []` でも同じです。

常駐 HTTP インスタンスを共有する場合:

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

### HTTP のみ対応のクライアント

```bash
export MAGI_MCP_TOKEN="十分に長いランダム文字列"   # 非ループバックでは必須
node dist/mcp/server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL:    http://127.0.0.1:8765/mcp
Header: Authorization: Bearer <MAGI_MCP_TOKEN>
```

`Origin` ヘッダを持つリクエスト（ブラウザからの呼び出し）は拒否されます。
`Host` がループバックでないリクエストも同様に拒否されます（DNS リバインディング対策）。

## 使いどころ

| 作業 | コストに見合うか |
|---|---|
| コミットやマージ前のコードレビュー | **はい** |
| 取り消せない破壊的操作の直前 | **はい** — ただしその場面だけ |
| トレードオフのある設計判断 | はい |
| 別案の洗い出し | はい |
| コードそのものを書く作業 | いいえ — 単一モデルの短いループの方が速い |
| 証拠（ログ・再現手順）が揃ったデバッグ | いいえ — まずログとテストを使う |
| 単純な質問、誤字修正、機械的なリネーム | いいえ |

`consult` はモデル呼び出し4回（3席＋統合）、`plan` と `review` は3回かかります。
**高くつく失敗の手前に置くゲート**として使い、普段使いのツールにはしないでください。

## セキュリティ

ソースコードを外部のモデルへ送るツールなので、境界の制御を重視しています。実装済みの対策:

| 対策 | 挙動 |
|---|---|
| fail-closed な veto | 第2席が応答不能・解析不能なら `REJECT` に倒す |
| fail-closed な JSON 解釈 | 修復や抽出を経た応答は `ok` にならない。未知の重要度は `high` 扱い |
| 空の応答 | 成功として扱わない |
| HTTPS + ホスト許可リスト | 未知のホストは拒否。リダイレクトも追従しない |
| Host / Origin 検査 | DNS リバインディングとブラウザ由来のリクエストを拒否 |
| 入力サイズ上限 | 本文 2 MB、subject 6万 / topic 8千 / context 2万文字 |
| 同時実行数の制限 | 4件まで。超えたら 503 |
| エラー応答 | クライアントには汎用コードのみ返し、詳細はマスクしてログへ |
| 機密の扱い | SecretStorage、キー値のマスク、上書き時の確認 |
| ヘッダ最小化 | OpenCode 用のセッションヘッダは `opencode.ai` 宛にだけ送る |

脅威モデルの全体は [SECURITY.md](SECURITY.md) を参照してください。

## 開発

```bash
npm run build           # コア + dist/mcp のビルド
npm test                # オフラインテスト 158件
npm run mcp:smoke       # プロトコル疎通（LLM呼び出しなし）
npm run mcp:security    # HTTP認証 / Host / Origin / ボディ上限の検査
npm run compress:bench  # 圧縮のメモリプロファイル（node --expose-gc）
npm run ci:review       # CI用のゲート付き差分レビュー
npm run mcp:live        # 実APIを1回叩く疎通確認（課金あり）
```

コードが守るべき不変条件は [CONTRIBUTING.md](CONTRIBUTING.md)、
変更履歴は [CHANGELOG.md](CHANGELOG.md) を参照してください。

## ライセンス

[MIT](LICENSE)。
