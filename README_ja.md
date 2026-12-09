# MAGI

**Flashクラスのモデルで、フロンティア級の審査精度を — API経由の3つのLLMアドバイザー、1つの評決。**

1. [概要](#1-概要)
2. [インストール方法](#2-インストール方法)
3. [使い方](#3-使い方)

**English README**: [README.md](README.md)

---

## 1. 概要

MAGIは、**コーディングにおけるflash級モデルの精度を高めるためのツール**です。

Flash級のモデル（DeepSeek Flash、Gemini Flash、GLM Flash、ローカルQwen…）は
高速かつほぼ無課金で、エージェントのループに最適です。ただし単体では
**それぞれ違う箇所を見落とし**、しかも使う側のフレーミングに同調しがちです。
MAGIは **重視する基準の異なる3つを並列に動かし**、fail-closedのルールで出力を
統合します。その結果、レビュー・立案・否決のようなタスクでは、
より大型のモデルを1回呼ぶコストの**約1/3で、それに迫る精度**を出せます。

### 特徴

| 特徴 | 実務上の意味 |
|---|---|
| **API経由でのLLM使用** | 各席は任意のOpenAI互換エンドポイントにHTTPSで直接アクセスします。ホスティング型プロバイダ、OpenCode inference、ローカルOllamaでも動きます。モデルの実行環境は同梱せず、キーは利用者が用意します。 |
| **コーディング用途に最適化** | 4つのモードがそのままワークフローのゲートに対応します。コミット前の`review`、実装前の`plan`、設計の`consult`、破壊的操作前の`veto`。 |
| **構造化出力の強制** | 既定で `response_format: json_object` を要求し、非JSONの応答は1回リトライ、途中で切れたJSONは修復して明示します。flashモデルを**信頼できる構造化出力源**に変えます。 |
| **fail-closedな統合** | 切り詰め・修復・欠落のある応答は決して「ok」と読まれません。未知の重要度は`high`扱い。第2席の反対は、呼び出し中に死んでも破壊的操作を止めます。 |
| **1つのコア、3つの surfaces** | 同じTypeScriptコアが **VS Code拡張** と **MCPサーバー**（stdio + ステートレスHTTP）、そしてCIゲートスクリプトを支えています。 |

### VS Code サイドバー（MAGIウィンドウ）

拡張機能はアクティビティバーの MAGI ビューに審議用 UI を内蔵しています:

- **セッションタブ** — 実行ごとにタブが立ち、審議は**並列実行**されます。各タブには
  自分の進行状況だけをライブ表示（各席の 🔄/✅/⚠️、consult は統合、veto は判定）。
  他クライアント（OpenCode など、MCP サーバーの `GET /live` 経由）で始めた実行も
  タブとして表示されます。
- **下部の入力バー**（Kilo Code と同等の密度）:
  - テキストボックスの上に **＋ 新規セッション**（`Ctrl+Enter` で送信）
  - **モード**ピッカー（相談 / 立案 / 審査 / 否決）は 履歴・ログ の隣
  - 各席（M / B / C）ごとの**モデルピッカー**（各接続先の `GET /models` から取得）と、
    席ごとの **推論強度**トグル行 — 対応プロバイダには `reasoning_effort` として送信
  - **設定ページ**（歯車アイコン）に席ごとの URL / モデル / APIキー欄
- **結果パネル**: 完了した実行は整形された webview で開き（表・リスト・コードブロック）、
  **Markdown保存** / **コピー** ボタン付き。履歴も同じ方法で開けます。
- コマンド（相談/立案/審査/否決/履歴/ログ）はタブのツールバーとステータスバーメニューにも。

キーと URL のペアリングは強制されます: キーは設定された接続先にしか送られません
（settings キー → settings URL、env キー → env URL、SecretStorage キー → 内蔵 URL のみ）。
このルールは審議実行とモデル一覧取得の両方で共通です。

### 3つの席

| 席 | 見る観点 | 既定モデル |
|---|---|---|
| **MELCHIOR-S** | それは本当か — 根拠・反証可能性・境界条件 | `deepseek-v4.1-flash` |
| **BALTHASAR-M** | それは安全か — 被害・取り消し可否・**単独否決権** | `hy4-flash` |
| **CASPER-K** | それは回るか — 手間・使い勝手・佇まい | `z-ai/glm-5.3-flash` |

### 4つのモード

| モード | 動作 | 向いている場面 |
|---|---|---|
| **consult** | 3席の分析を統合し、意見が割れた点は残す | 設計判断、方針の妥当性確認 |
| **plan** | 切り口の異なる3案を A / B / C として出す | 実装アプローチの選定 |
| **review** | 同じ対象を3視点で査定し、重要度付きでまとめる | コード、diff、設計書 |
| **veto** | 3席が投票。第2席の反対は単独で確定する | 破壊的な操作の直前 |

### 正直な限界

深い推論や長いコンテキストを要する作業で、フロンティアモデルの代わりに
なるもの**ではありません**。`consult` はモデル呼び出し4回（3席＋統合）、
`plan` と `review` は3回です。[3.3 使いどころ](#33-使いどころ)を参照してください。

> **クリーンルーム実装。** ゼロから書き起こしたもので、他のMAGI実装の
> コード・プロンプト・ファイルは一切含んでいません。

---

## 2. インストール方法

### 2.1 動作要件

- Node.js **20 以上**
- 設定する各プロバイダのAPIキー（OpenAI互換エンドポイントなら何でも）
- 任意：拡張機能を使う場合は VS Code **1.90 以上**

### 2.2 インストール方法（ソースからビルド）

MAGI は Node.js 20 以上で動きます。次のどちらかの方法でインストールしてください。
どちらも最後に `.env.local` へ API キーを記入する作業だけ手作業で残ります。

#### 方法A: コマンドでインストール（おすすめ）

ターミナル（macOS/Linux/WSL）または PowerShell（Windows）を開いて:

```bash
git clone https://github.com/mitsu-evo/magi.git
cd magi
./magi-setup/install.sh
```

Windows の PowerShell の場合:

```powershell
git clone https://github.com/mitsu-evo/magi.git
cd magi
powershell -ExecutionPolicy Bypass -File .\magi-setup\magi-setup.ps1
```

このコマンド1つで、次のことが自動で行われます:

1. Node.js 20+ かどうかの確認
2. `npm install`（依存関係の導入）と `npm run build`（ビルド）
3. `.env.local` の作成（まだ無い場合。API キーは後で記入）
4. OpenCode への登録（`mcp.servers.magi` の追加 + コマンド/スキルの配置）
5. `magi.vsix` の VS Code への導入（`code` コマンドがある場合のみ）

うまく行かないときは `--check`（Windows: `-Check`）を付けると、変更せずに
何が行われるかだけ確認できます。

#### 方法B: GUI でインストール（マウス中心）

1. GitHub のリポジトリページ右上の緑の **「Code」** ボタン → **「Download ZIP」** をクリック
2. ダウンロードした ZIP を展開（右クリック →「すべて展開」など）
3. **Windows**: 展開したフォルダ内の `magi-setup\magi-setup.exe` をダブルクリック
   - 「Windows によって PC が保護されました」と出たら **「詳細情報」→「実行」**
   - 黒い画面が開いて自動でインストールが進みます。終わったら閉じて OK
4. **macOS / Linux**: 展開したフォルダ（`magi-main` など）でターミナルを開き、
   次のコマンドを実行します:

   ```bash
   bash ./magi-setup/install.sh
   ```

   - ターミナルは `magi-setup` フォルダが見える場所（リポジトリ直下）で開いてください
     （`ls` で `magi-setup` が表示されるか確認）
   - macOS: フォルダを右クリック →「フォルダに新規ターミナル」
   - Linux: フォルダ内で右クリック →「端末で開く」
   - ZIP ダウンロード版は実行権限が付かないことがあるため、`bash` 経由で実行します
   - ※ `.sh` ファイルのダブルクリックでは何も起きません
5. **VS Code 拡張だけを GUI で入れる場合**:
   VS Code の拡張機能ビュー → 右上「…」→ **「VSIX からのインストール...」** →
   展開したフォルダの `magi-setup/magi.vsix` を選択
6. **API キーの記入**: 展開したフォルダの `.env.local` をメモ帳や VS Code で開き、
   MELCHIOR / BALTHASAR / CASPER の3つのキーを書き換えて保存
   （VS Code 拡張の `MAGI: APIキーを設定` から入れることもできます）

#### 手動でビルドする場合（上級者向け）

自動スクリプトを使わずに自分で実行する場合:

```bash
npm install
npm install --prefix extension
npm run build
```

この後、`.env.local` を `.env.local.example` からコピーして作成し、
OpenCode を使う場合は `~/.config/opencode/opencode.jsonc` へ手動で登録します。

### 2.3 プロバイダの設定

```bash
cp .env.local.example .env.local   # APIキーを記入
```

`.env.local` はgit管理外で、コミットしてはいけません。優先順位は
実環境変数 > このファイル、VS Codeではさらに SecretStorage が優先されます。
OpenAI互換ならローカルモデルでも動きます:

```dotenv
MELCHIOR_BASE_URL=http://127.0.0.1:11434/v1
MELCHIOR_API_KEY=ollama
MELCHIOR_MODEL=qwen3:14b
```

### 2.4 課金なしで動作確認

```bash
npm test             # オフラインテスト 158件
npm run mcp:smoke    # MCPプロトコル（stdio + HTTP）
npm run mcp:security # HTTP認証 / Host / Origin / ボディ上限
```

### 2.5 VS Code 拡張機能

ビルド済みパッケージが [`magi-setup/magi.vsix`](magi-setup/magi.vsix) に同梱されています。
`code` CLI が PATH にあれば、`magi-setup/install.sh` と
`magi-setup/magi-setup.ps1` が自動で導入します
（無効化: `--skip-extension` / `-SkipExtension`）。

```bash
code --install-extension magi-setup/magi.vsix   # または VS Code > 拡張機能 > ... > VSIX からインストール

# ソースから作り直す場合:
npm run ext:package
code --install-extension extension/magi-0.2.1.vsix
```

コマンド: 相談 / 立案 / 審査 / 否決チェック / APIキー設定 / `.env.local` 取り込み /
履歴 / 出力ログ / **SKILL.md インストーラ**（MCP対応エージェント向け）に加え、
[1. 概要](#1-概要)で説明したサイドバー審議ウィンドウ。キーバインドは
`Ctrl+Alt+C/P/R`、エディタ右クリックメニューとステータスバーからも呼べます。
設定は `settings.json` の `magi.*`。**APIキーの推奨保存先は SecretStorage**
（`MAGI: APIキーを設定`）です。拡張は `machine` スコープの
`magi.<unit>.apiKey`（settings.json に**平文**で保存、Settings Sync 非対象、
ワークスペース/共有設定には絶対に入れない）も受け付けます。
拡張はコアを直接呼ぶため **MCPサーバーは不要**です。

### 2.6 OpenCode

`~/.config/opencode/opencode.jsonc` — **V2の形式**（`type: "local"`、
`command` は**配列**）に注意。V1形式の文字列だと `mcp` セクション全体が
サイレントに破棄されます:

```jsonc
{
  "mcp": {
    "servers": {
      "magi": {
        "type": "local",
        "command": ["node", "<repo>/dist/mcp/server.js", "--transport", "stdio"]
      }
    }
  }
}
```

スラッシュコマンド（`/magi-plan`、`/magi-review`、`/magi-consult`、
`/magi-veto`、`/magi-config`、`/magi-doctor`）は
[`integrations/opencode/commands/`](integrations/opencode/commands) に同梱してあります。
`magi` フォルダを `~/.config/opencode/commands/` にコピーしてください。
設定変更はライブで反映され、必要なら `/reload` を実行します。

常駐HTTPインスタンスを共有する場合:

```jsonc
{ "magi-http": { "type": "remote", "url": "http://127.0.0.1:8765/mcp" } }
```

### 2.7 Claude Code / Claude Desktop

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

### 2.8 Codex CLI

`~/.codex/config.toml`:

```toml
[mcp_servers.magi]
command = "node"
args = ["<repo>/dist/mcp/server.js", "--transport", "stdio"]
```

### 2.9 HTTPのみ対応のクライアント

```bash
export MAGI_MCP_TOKEN="十分に長いランダム文字列"   # 非ループバックでは必須
node dist/mcp/server.js --transport http --host 127.0.0.1 --port 8765
```

```
URL:    http://127.0.0.1:8765/mcp
Header: Authorization: Bearer <MAGI_MCP_TOKEN>
```

ブラウザ由来のリクエスト（`Origin` ヘッダ付き）と、`Host` がループバックでない
リクエストは拒否されます（DNSリバインディング対策）。本文は2MB、
同時実行は4件までです。

---

## 3. 使い方

### 3.1 MCPツール一覧

| ツール | 引数 | 戻り値 |
|---|---|---|
| `magi_consult` | `topic`, `context?`, `sessionId?`, `participants?` | `{mode, synthesis, units}` |
| `magi_plan` | `topic`, `context?`, `sessionId?`, `participants?` | `{mode, plans[]}` |
| `magi_review` | `subject`, `focus?`, `sessionId?`, `participants?` | `{mode, overall, totalFindings, units}` |
| `magi_veto` | `action`, `context?`, `sessionId?`, `participants?` | `{mode, verdict, votes}` |
| `magi_live` | `sessionId?` | 全セッションの進行状況（または指定1件） |
| `magi_config` | `action`（`show`/`set`/`reload`/`snippet`）, `key?`, `value?` | 設定の表示・変更・再読み込み・スニペット生成 |

入力上限: `subject` 6万、`topic` 8千、`context` 2万文字。4万5千文字を超える
審査対象は自動圧縮されます（危険コメントは保持、省略箇所は明示）。
`sessionId` はライブ表示のセッションを識別し、並列実行を区別します。
`participants` で参加席を絞り込めます（veto は必ず BALTHASAR を保持 —
拒否権席を外すことはできません）。

### 3.2 チャットUIから設定する

`magi_config` により、設定操作が会話の一部になります。どのハーネスでも同じです:

- 「MAGIの設定を見せて」→ `magi_config {action:"show"}`
- 「MELCHIORのモデルをXに変えて」→ `magi_config {action:"set", key:"MELCHIOR_MODEL", value:"X"}`

ルール: 設定できるのは非機密キーのみ（`<UNIT>_MODEL`, `<UNIT>_BASE_URL`,
`<UNIT>_MAX_TOKENS`, `<UNIT>_JSON_MODE`, `MAGI_ENV_FILE`）。変更は `.env.local`
に書き込まれ（コメント保持）、即時適用されます。APIキーは**model context経由では
受け付けません** — `.env.local` を直接編集するか、VS Code拡張のSecretStorage
取り込みを使ってください。

OpenCodeの設定ファイル変更はライブ反映です。新しいサーバーが現れない場合は
`/reload` を実行します。

### 3.2.1 stdio ↔ http のワンボタン切替

**VS Code** — ステータスバー `📢 MAGI` のメニュー、またはコマンドパレットから:

| コマンド | 動作 |
|---|---|
| `MAGI: MCPトランスポートを切替` | `magi.mcp.transport` を切替（stdio ↔ http）。httpならサーバー起動を提案、stdioへ戻すなら停止を提案 |
| `MAGI: MCP HTTPサーバーを起動 / 停止` | `node dist/mcp/server.js --transport http` を **VS Code を閉じても生存する detached プロセス**として起動。稼働状態は `/healthz` で判定、stderr は拡張ストレージのログへ、**PID も記録**します。停止時は対象を照合してから kill します — コマンドラインが MAGI の `server.js` であるプロセス（または記録済み PID）だけを停止し、**同じポートにいた無関係なプロセスは拒否して停止しません**。サーバーは `magi.mcp.host` を明示変更しない限りループバックにバインドし（非ループバックには `MAGI_MCP_TOKEN` が必要）、実際のバインド先は起動時にログへ出力します。 |
| `MAGI: MCP設定スニペットをコピー` | 貼り付け先を選択（OpenCode / Claude Desktop / Claude Code / Codex / HTTP URL）— 現在のトランスポートに応じた設定をクリップボードへコピー。設置先のJSONにそのまま貼り付け可能 |
| `MAGI: MCP導入ガイドを開く` | 全ハーネス分の設定スニペットを一覧表示する設定風パネル。トランスポート切替ボタンと、ブロックごとのコピー button付き |
| `MAGI: 審議パネルを開く` | サイドバーの審議ウィンドウへフォーカス |

関連設定: `magi.mcp.transport`、`magi.mcp.host`、`magi.mcp.port`、
`magi.mcp.serverPath`（既定は `<repo>/dist/mcp/server.js`）。

**OpenCode** — `/magi-transport stdio|http`（`integrations/opencode/commands/` 同梱）:
`opencode.jsonc` 内の `magi`（stdio）と `magi-http`（http）の `disabled` を入れ替え、
`/reload` の実行を案内します。内蔵の `/mcps` パネルで接続/切断する方法もあります。

スニペットはどのハーネスからでも
`magi_config {action:"snippet", key:"<target>", value:"<transport>"}` で取得できます。

### 3.3 使いどころ

| 作業 | コストに見合うか |
|---|---|
| コミットやマージ前のコードレビュー | **はい** |
| 取り消せない破壊的操作の直前 | **はい** — ただしその場面だけ |
| トレードオフのある設計判断 | はい |
| 別案の洗い出し | はい |
| コードそのものを書く作業 | いいえ — 単一モデルの短いループの方が速い |
| 証拠が揃ったデバッグ | いいえ — まずログとテストを使う |
| 単純な質問、誤字修正、機械的リネーム | いいえ |

**高くつく失敗の手前に置くゲート**として使い、普段使いのツールにはしないでください。

### 3.4 CIゲート

`npm run ci:review` が差分をレビューしてから取り込みます。コストゲートが先に動きます:
シークレット風のdiffは**プロバイダに何も送らず**失敗、実質変更40行未満はスキップ、
**critical の評決のみ**でジョブが失敗します。ワークフロー例:
[.github/workflows/ci.yml](.github/workflows/ci.yml)。

### 3.5 セキュリティ

ソースコードがマシンの外に出るツールなので、境界の制御は実装として存在します:

| 対策 | 挙動 |
|---|---|
| fail-closed な veto | 第2席が応答不能・解析不能なら `REJECT`。拒否権席（BALTHASAR）は `participants` で絞ってもコアが強制保持 |
| fail-closed な JSON 解釈 | 修復を経た応答は `ok` にならない。未知の重要度は `high` 扱い |
| HTTPS + ホスト許可リスト | 未知のホストは拒否。リダイレクトも追従しない |
| Host / Origin 検査 | DNS リバインディングとブラウザ由来のリクエストを拒否 |
| 入力サイズ上限 | 本文 2 MB、subject 6万 / topic 8千 / context 2万文字 |
| 同時実行数の制限 | 4件まで。超えたら 503 |
| エラー応答 | クライアントには汎用コードのみ返し、詳細はマスクしてログへ |
| 機密の扱い | SecretStorage、キー値のマスク、上書き時の確認。キーは設定された接続先にしか送られない（審議実行・モデル一覧取得の両方で強制） |
| ヘッダ最小化 | OpenCode 用のセッションヘッダは `opencode.ai` 宛にだけ送る |

脅威モデルの全体は [SECURITY.md](SECURITY.md) を参照してください。

### 3.6 開発

```bash
npm run build           # コア + dist/mcp のビルド
npm test                # オフラインテスト 200件（コア）+ 60件（拡張）
npm run mcp:smoke       # プロトコル疎通（LLM呼び出しなし）
npm run mcp:security    # HTTP認証 / Host / Origin / ボディ上限の検査
npm run compress:bench  # 圧縮のメモリプロファイル（node --expose-gc）
npm run ci:review       # CI用のゲート付き差分レビュー
npm run mcp:live        # 実APIを1回叩く疎通確認（課金あり）
```

コードが守るべき不変条件は [CONTRIBUTING.md](CONTRIBUTING.md)、
変更履歴は [CHANGELOG.md](CHANGELOG.md)。
[English README](README.md)。

## ライセンス

[MIT](LICENSE)。
