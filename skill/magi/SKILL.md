---
name: magi
description: |
  MAGI MCPサーバー（magi_consult / magi_plan / magi_review / magi_veto / magi_config / magi_live）を使って、
  3体の性格の異なるLLMアドバイザー（MELCHIOR/BALTHASAR/CASPER）に合議判断をさせる。
  コストが高い（1呼び出しで3〜4回のLLM呼び出し、実行1〜2分）ため、必ず下記のゲート判断を通してから呼ぶ。
  以下で使用:「MAGIで審議して」「magi review して」「magi consult」「magi veto」「破壊的操作の前に第三者確認」
  「アーキテクチャの意思決定を審議して」「実装を審査して」「ループに陥ったから意見をもらって」「/magi」
  "magi consult", "magi review", "magi veto", "deliberate this with MAGI", "second opinion on this design"。
  以下には使用しない: 実質20行未満のtypo・コメント修正・機械的リネーム／
  lint・testで検証可能なこと／単純な事実確認／すでにreview済みdiffの再審査（新規diffがない場合）／
  タスクに時間制限があり待てない場合。
---

# MAGI — 3体のLLMによる合議システム

MELCHIOR（分析）・BALTHASAR（代替案）・CASPER（実務査定）の3体が独立した見解を出し、
集約して1つの結論を出す。破壊的操作のブレーキ、設計の死角、リファクタの品質ゲートに使う。

## 接続（MCPサーバー）

どのクライアントからも同じサーバーを使う。サーバー実体: `{{MAGI_SERVER_PATH}}`。
APIキーは `{{MAGI_ENV_FILE}}`（クライアントが別cwdで起動する場合は環境変数 `MAGI_ENV_FILE` で明示指定）。

- **OpenCode** (`opencode.jsonc` → `mcp.servers`):
  ```json
  "magi": { "type": "local", "command": ["node", "{{MAGI_SERVER_PATH}}", "--transport", "stdio"] }
  ```
- **Kilo Code** (`.kilocode/mcp.json`): タイムアウトは300秒にする（デフォルト60秒では1審議が収まらない）
  ```json
  { "mcpServers": { "magi": { "command": "node", "args": ["{{MAGI_SERVER_PATH}}", "--transport", "stdio"], "env": { "MAGI_ENV_FILE": "{{MAGI_ENV_FILE}}" }, "timeout": 300 } } }
  ```
- **常駐HTTP**: 「MAGI: MCP HTTPサーバーを起動」または `node dist/mcp/server.js --transport http` でデタッチ起動（VS Code終了後も生存）。
  対応クライアントは `http://127.0.0.1:8765/mcp` に接続（非ループバックバインドにはトークン必須）。
- **Claude Code**: `claude mcp add magi -- node {{MAGI_SERVER_PATH}} --transport stdio`
- スニペット全文はVS Code拡張「MAGI: MCP設定スニペットをコピー」または MCPツール `magi_config` の `action: "snippet"` で取得。

## ツール一覧

| ツール | 用途 | 主な引数 |
|---|---|---|
| `magi_consult` | 相談。3席に同じ相談を投げ、結論・一致点・割れた点を返す（採決なし） | `topic`(必須,8000字まで), `context`, `profile?` |
| `magi_plan` | 立案。3席が別切り口でA/B/C案を作る | `topic`(必須), `context`, `profile?` |
| `magi_review` | 審査。3視点で査定しseverityつきの指摘を返す | `subject`(必須,60000字まで), `focus`, `profile?` |
| `magi_veto` | 否決チェック。破壊的操作の可否判定（REJECT時は実行しない） | `action`(必須), `context`, `profile?` |
| `magi_config` | プロファイル・設定表示・変更・スニペット生成 | `action`: `profiles`/`show`/`set`/`reload`/`snippet`, `profile?`, `target?` |
| `magi_live` | 審議の進行状況（引数なし。実行中/直近1回のみ） | なし |

審議4ツールは `profile: "flash"` のように呼び出しごとの設定プロファイルを指定できる。
省略時は `MAGI_PROFILE`、それも未設定なら従来設定を使う。利用可能な名前は
`magi_config {action:"profiles"}` で確認し、未登録名を推測で指定しない。
`set` は既定プロファイルへ書き、基底設定は `target:"base"` を明示する。
`value:""` は削除（APIキーも削除のみ可、プロファイルのURL/キーは対で削除）。
HTTPでは set/reload が既定で無効。

## ゲート判断（呼ぶ前に必ず実施）

次のいずれかに当てはまるときだけ呼んでよい（複数該当時は1モードに絞る）:

| # | 条件 | モード |
|---|---|---|
| 1 | 破壊的・不可逆な操作の直前（`git push --force`、`rm -rf`、DB初期化、既存ファイルのまとめて上書き） | **veto（免除なし・必須）** |
| 2 | 新規アーキテクチャ / 技術選定 / 複数モジュールにまたがるリファクタの着手前 | plan |
| 3 | 実質変更40行超、または複数モジュール / スキーマ / API契約 / セキュリティ関連コードに触れる | review |
| 4 | 同じアプローチで2回連続失敗した（ループに陥っている） | consult（エラーログ+試した手順をcontextに） |
| 5 | ユーザーが明示的に要求した | 指定されたモード |

**skip条件（どれか1つでも当てはまれば呼ばない）**:
実質20行未満の機械的変更 / すでにreview済みdiffの再審査 / lint・testで検証可能なこと / 時間制限で待てない場合。

**エスカレーション順**: セルフチェック → lint/test → 単一モデルの自己レビュー →（ゲートを満たすときのみ）MAGI → ユーザー確認。

## 呼び方のルール

1. 呼ぶ前に1行報告: `MAGI: <モード>（理由: <ゲート該当番号>）`
2. contextは**要約して**渡す。reviewはdiffのみ、consultはログ/設計要約のみ。ファイル全文を渡さない
3. reviewのoverallが **critical の場合は作業完了を報告せず**、修正してから再審査する
4. consultの「意見が割れた点」やvetoのDEADLOCKは**ユーザーにそのまま報告する**（自分の判断で潰さない）
5. vetoがREJECT/DEADLOCKのときは操作を実行しない
6. `magi_live` をポーリングして進捗を表示してよい（審議中のみ）

## 出力の扱い

返ってくるJSONは `{ result, consensus, disagreements, veto? }` 形式。このスキルでは
`result`（合議結果）をそのまま伝え、`disagreements` は潰さずに列挙する。詳細や履歴は
VS Code拡張の「MAGI: 履歴を開く」・出力ログで確認できる。
