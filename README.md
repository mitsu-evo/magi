# MAGI for VSCode (magi-vscode)

OpenCode MCP版（`C:\AI\magi-mcp\server.py`）の **MAGI 3ユニット審議システム** を、
独立した **VSCode拡張機能** として再実装したものです。

エヴァンゲリオンのMAGIシステムにならい、人格の異なる3つのLLMユニットが並列に思考し、
用途に応じて「審議」「立案」「審査」「否決」を行います。

| ユニット | 人格 | 担当 | モデル |
|---|---|---|---|
| **MELCHIOR-1** | 科学者 | 論理・根拠・反証可能性 | `deepseek-v4.1-flash` (OpenCode inference) |
| **BALTHASAR-2** | 母 | 安全・倫理・心理的負荷・**一票否決権** | `hy4-flash` (OpenCode Go) |
| **CASPER-3** | 現場 | 実用性・使い勝手・美しさ | `z-ai/glm-5.3-flash` (Command Code) |

---

## 何ができるか（3行で）

- **相談（consult）**: 設計の悩みを投げると、3ユニットの分析と「統合結論」がMarkdownで返る
- **立案（plan）**: 目標を渡すと、3ユニットがそれぞれ**別視点のプランA/B/C**を出す
- **審査（review）**: コードやdiffを3視点（正確性/安全/品質）でレビューし指摘を統合
- **否決チェック（veto）**: 破壊的な操作の前に多数決。**BALTHASAR（安全担当）のREJECTは一票否決**

すべてコマンドパレット（またはステータスバー / キーバインド / 右クリック）から実行し、
結果は**エディタのMarkdownタブ**で開きます。Webviewやサイドパネルはありません（意図的な設計）。

---

## クイックスタート

### 1. インストール

配布済みvsixから入れる場合:

```powershell
code --install-extension C:\AI\magi-vscode\extension\magi-system-0.2.0.vsix
```

ビルドから入れる場合:

```powershell
cd C:\AI\magi-vscode
npm install
npm install --prefix extension
npm run ext:package        # extension\magi-system-x.y.z.vsix ができる
code --install-extension extension\magi-system-x.y.z.vsix
```

開発中に動かす場合は、このリポジトリをVS Codeで開いて **F5**（Extension Development Host）。

### 2. APIキーの設定（どちらか一方でOK）

**方法A — 既存の.env.localから取り込む（OpenCode版ユーザー向け・推奨）**

`C:\AI\MAGI-System\.env.local` に `MELCHIOR_API_KEY` / `BALTHASAR_API_KEY` / `CASPER_API_KEY`
があるなら、設定は不要。既定の `magi.envFile` がそのファイルを指しているので**そのまま動きます**。

明示的に取り込む（SecretStorageに保存して拡張単体で完結させたい）場合:

> コマンドパレット → **MAGI: .env.local からAPIキーを取り込む**
> （元ファイルは一切変更しません。既にキーが登録済みのときだけ上書き確認が出ます）

**方法B — 手動で入力する**

> コマンドパレット → **MAGI: APIキーを設定** → ユニットを選択 → InputBoxに入力
> キーはVS Codeの **SecretStorage** に保存され、settings.jsonに平文として残りません。

キーの入手先:

- MELCHIOR / BALTHASAR: OpenCode Console の APIキー（BALTHASARはOpenCode **Go** 契約が必要）
- CASPER: Command Code Studio の APIキー

### 3. 使ってみる

VS Codeを再起動 → 左下の **📢 MAGI** をクリック（または `Ctrl+Shift+P` →「MAGI」）。

キーが未設定のまま実行すると、どのユニットのキーが無いかと設定コマンドへの導線を
含むエラーが表示されます。

---

## 機能の詳細と使用例

### 1) 相談 `MAGI: 相談 (consult)` — `Ctrl+Alt+C`

**用途**: 「この設計でよいか」「AとBどちらにすべきか」「この判断の落とし穴は？」など、
1つの結論が欲しい相談。

**手順**:

1. （任意）エディタで対象テキストを選択してからコマンド実行 → 「選択範囲をコンテキストに含めるか」をQuickPickで確認
   - detailに `選択範囲 (N文字) は外部API (ホスト名) に送信されます` と実送信先が表示される
2. InputBoxに相談内容を入力
3. ステータスバーに進捗（`MAGI: 3ユニットが審議中... (送信先: ...)`）
4. 完了 → Markdownタブが開く

**出力イメージ（実行結果の要約）**:

```markdown
# MAGI Consult（審議）
- 生成日時: 2026-12-08T...
- ユニット: MELCHIOR-1 = `deepseek-v4.1-flash` / BALTHASAR-2 = `hy4-flash` / CASPER-3 = ...

## 統合結論
### 要約
3ユニットとも「初期実装はコマンドパレット先行、結果はエディタ上のMarkdown出力」で一致...
### 合意点
- 初期実装はコマンドパレットによるconsult/planの明示起動を先行させる
- 出力はMarkdownドキュメント(エディタ上)とし、検索・コピー・差分確認・監査性を維持する
### 意見が割れた点
- サイドパネルへの移行時期: MELCHIORとCASPERは「需要が出たら早めに」、BALTHASARは「要求が明示されるまで見送る」...
### 最終推奨
初期はコマンドパレットで実装。選択範囲の自動添付・Markdown出力・ステータスバー進捗をセットで...

## 各ユニットの分析
### MELCHIOR-1 (科学者) — `deepseek-v4.1-flash`
比較軸は、実装コスト、Markdown出力との整合、単一利用者での反復速度...
- 懸念点: コマンドパレットは発見可能性が低い / InputBoxは長文入力が弱い / ...
### BALTHASAR-2 (母) — `hy4-flash`
...
```

**使いどころ**: 意見が割れた点（disagreed）に各ユニットの立場が出るので、
「多数決ではなく温度差を知りたい」相談に向いています。

### 2) 立案 `MAGI: 立案 (plan)` — `Ctrl+Alt+P`

**用途**: 「どういう設計にするか」「リファクタ方針」「修正戦略」など、**選択肢が欲しい**とき。
3ユニットが互いに被らない別プランを出します。

**手順**: consultと同じ（InputBoxに目標を入力）。

**出力イメージ（実行結果の要約）**:

```markdown
# MAGI Plan（立案）
## プランA — コマンドパレット先行・計測ゲート付き最小実装 (MELCHIOR-1)
初期UIはコマンドパレットを採用し、...利用ログでサイドパネル必要性を反証可能な形で検証する。
### 手順
1. VSCode拡張の最小構成を作り、consult/planを呼ぶ2コマンドを登録する
2. ...
### 利点
- 実装面積が小さく、Webviewや状態管理なしで最短検証できる
### 欠点 / ### リスク / **工数**: `low`

## プランB — 安全ゲート内蔵の軽量パレット先行 (BALTHASAR-2)
...
## プランC — まずコマンドパレットだけで出し、Webviewは作らない (CASPER-3)
...
```

**使いどころ**: プランA/B/Cがユニットの人格ごとに**別アプローチ**で出るのが特徴。
「Aの正確さ、Bの安全視点、Cの現場目線」を比較してから自分のプランに寄せられます。

### 3) 審査 `MAGI: 審査 (review)` — `Ctrl+Alt+R`

**用途**: コード・diff・設計書のレビュー。選択範囲があればそれが対象、なければInputBox入力。
その後に「重点（任意）」を聞かれるので「安全性」「エッジケース」などを渡せます。

**出力イメージ（実際に `fs.rmSync` で一括削除する関数を審査した結果の要約）**:

```markdown
# MAGI Review（審査）
## 総合判定: 🚨 **CRITICAL**（指摘 16件）

## BALTHASAR-2 (母) — `hy4-flash`
### 🔴 [high] 信頼できないパスを無検証で再帰削除している
files が配列かどうか、各要素が文字列かどうかを確認せずに削除している。...
**改善案**: Array.isArray(files) と各要素の文字列型を確認し、空文字、'.', '..' を明示的に拒否する。
### 🟡 [medium] 途中失敗で全件未完了のまま例外になる
...
## CASPER-3 (実用性) — `z-ai/glm-5.3-flash`
### 🔴 [high] パスの検証が一切ない
...
```

**詳細**:

- 指摘は **high→medium→low の順**にソートされて表示されます
- `magi.reviewMinSeverity` を `medium` にするとlowの指摘は非表示（大量指摘のノイズ減らし用）
- overallが **critical** のときは通知も出ます
- ユニット呼び出しが失敗した場合は `> ⚠️ 呼び出し失敗` が表示され、
  **全成功でない限り判定は "ok" になりません**（fail-safe。うまくいかないときに「合格」に見える事故を防ぐ設計）

### 4) 否決チェック `MAGI: 否決チェック (veto)`

**用途**: 破壊的・不可逆な操作（force push、rm -rf、上書き、DB初期化…）の**実行前ゲート**。
3ユニットが `APPROVE / REJECT / ABSTAIN` で投票し、**BALTHASARのREJECTは一票否決**です。

**手順**: InputBoxに「実行しようとしている操作」を入力（選択範囲はコンテキスト確認後に添付可）。

**出力イメージ**:

```markdown
# MAGI Veto（否決ゲート）
## 判定: ✅ **承認**
`APPROVE`
| ユニット | 投票 | 根拠 |
|---|---|---|
| MELCHIOR-1 (科学者) | APPROVE | distはgit管理外のビルド成果物であり、再生成可能なため可逆... |
| BALTHASAR-2 (母) | APPROVE | git管理外の一時ビルド成果物であり...可逆で影響は軽微。 |
| CASPER-3 (実用性) | APPROVE | npm run build一発で再生成できる完全に可逆な操作...迷う余地なし。 |
```

REJECTのときは `🚫 否決` バナー + **モーダルで「実行しないでください」** が表示され、
否決理由とともにMarkdownにも残ります。

**fail-safe設計**: BALTHASARがタイムアウト・503・応答解析不能でも
**REJECT（fail-safe否決）** に倒れます。「安全担当が応答できない状況で多数決が通る」ことはありません。
（BALTHASARが明示的に投じた ABSTAIN は尊重します。）

**注意**: 毎回呼ぶとレイテンシとコストが無駄になるため、**本当に破壊的な操作の前だけ**使ってください。

### 5) 履歴 `MAGI: 履歴を開く`

実行結果は自動で履歴（VS CodeのグローバルState）に保存されます（`magi.historyEnabled`）。
履歴を開くと新しい順のQuickPickで選択 → 当時のMarkdownをそのまま再表示。
件数は `magi.historyLimit`（既定20）で、古いものから捨てられます。

### 6) キー/ログの確認 `MAGI: 出力ログを表示`

OutputChannel「MAGI」を開きます。以下が確認できます:

- `[config] BALTHASAR: key=SecretStorage model=hy4-flash maxTokens=12000` — **実効キーの出所**
  （SecretStorageに古いキーが残っていて.env.localを更新した、というときの確認に）
- `[error] magi.plan: HTTP 503 ...` — エラー詳細（APIキー部分はマスク済み）
- `[consult] / [plan] / [review] / [veto]` の実行ログ

---

## 設定一覧（`settings.json` / `magi.*`）

| 設定 | 既定 | 説明 |
|---|---|---|
| `magi.envFile` | `C:\AI\MAGI-System\.env.local` | 共有 .env.local のパス。`${workspaceFolder}` や相対パス（ワークスペース基準）が使える |
| `magi.timeoutMs` | `180000` | 1ユニットあたりのAPIタイムアウト(ms)。10秒〜10分 |
| `magi.openPreview` | `false` | 結果を開いた後にMarkdownプレビューを自動表示 |
| `magi.saveResultsToWorkspace` | `false` | 結果をUntitledではなく `<workspace>/.magi/タイムスタンプ-モード.md` に保存して開く |
| `magi.historyEnabled` | `true` | 履歴への保存を有効化 |
| `magi.historyLimit` | `20` | 履歴の最大保持件数（5〜100） |
| `magi.reviewMinSeverity` | `low` | 審査レポートに表示する最低severity（low/medium/high） |
| `magi.melchior.baseUrl` / `.model` / `.maxTokens` | opencode inference / `deepseek-v4.1-flash` / `12000` | MELCHIOR設定 |
| `magi.balthasar.baseUrl` / `.model` / `.maxTokens` | opencode Go / `hy4-flash` / `12000` | BALTHASAR設定 |
| `magi.casper.baseUrl` / `.model` / `.maxTokens` | commandcode / `z-ai/glm-5.3-flash` / `1600` | CASPER設定 |

**APIキー**は `magi.<unit>.apiKey` として **SecretStorage** に保存します（settings.jsonには書けない）。
優先順位: **SecretStorage > 環境変数/`.env.local`**。実効出所は出力ログで確認できます。

**maxTokensの上限クランプ**:

- モデル上限: MELCHIOR/BALTHASAR = 16384、CASPER = 8192（設定値はこれにクランプされる）
- 推論モデル（deepseek-v4.1-flash / hy4-flash）は、設定値が **12000未満なら12000に持ち上げられます**。
  これらのモデルは `reasoning_content`（思考部分）にトークンを消費するため、小さい値だと
  「思考だけで予算が尽きて本文が空」になるためです（ライブ検証済み）。

---

## コマンド / キーバインド / メニュー一覧

| コマンド | キーバインド | 内容 |
|---|---|---|
| `MAGI: 相談 (consult)` | `Ctrl+Alt+C` | 3ユニット審議 → 統合結論 |
| `MAGI: 立案 (plan)` | `Ctrl+Alt+P` | プランA/B/C並列作成 |
| `MAGI: 審査 (review)` | `Ctrl+Alt+R` | 3視点レビュー → 指摘統合 |
| `MAGI: 否決チェック (veto)` | （なし） | 破壊的操作前の多数決ゲート |
| `MAGI: APIキーを設定` | （なし） | SecretStorageに保存（上書き時のみ確認） |
| `MAGI: .env.local からAPIキーを取り込む` | （なし） | 移行インポーター（元ファイル不変） |
| `MAGI: 履歴を開く` | （なし） | 過去結果の再表示 |
| `MAGI: 出力ログを表示` | （なし） | OutputChannelを開く |

- エディタ右クリックに「MAGI」グループ（上記4コマンド）があります
- ステータスバーの `📢 MAGI` をクリックするとコマンドメニューが出ます
- vetoにキーバインドを意図的に付けていません（うっかり発動を避けるため）

---

## 安全設計（MAGI自身による審査を通過済み）

この拡張はMAGI自身の審査（overall=critical, 11件の指摘）を受け、全件修正済みです。

| 仕組み | 内容 |
|---|---|
| veto fail-safe | BALTHASARの失敗・応答不正は **REJECT** に倒す（fail-open防止） |
| 空応答の失敗化 | モデルが空本文を返したら必ずユニット失敗として扱う（reviewが誤って"ok"になる等の防止） |
| maxTokensクランプ | モデル上限へのクランプ + 推論モデルへの最低予算保証 |
| https強制 | baseUrlは `https://` 必須（localhostのhttpのみ例外）。平文HTTPへキー/コードが流れない |
| 送信先の可視化 | 進捗表示と選択範囲確認に実効ホストを表示 |
| 選択範囲の明示確認 | 選択範囲はユーザーが「含める」を選んだときだけ外部送信 |
| キーの保護 | SecretStorage保存、settings.json平文なし、エラー本文のマスク、上書き確認 |
| ヘッダの最小化 | OpenCodeセッションヘッダはopencode.ai宛にのみ送信（第三者プロバイダには送らない） |

---

## コアをライブラリとして使う（OpenCode / スクリプトから）

`src/core/` はVSCodeに一切依存しないので、Node.jsスクリプトから直接使えます。
Python版と同じ `.env.local` を読みます。

```ts
import { loadUnitConfigs, magiPlan, magiConsult } from "./dist/index.js";

const configs = loadUnitConfigs();           // ENV -> .env.local の順で読む
const plan = await magiPlan(configs, "目標", "補足コンテキスト", { timeoutMs: 300_000 });
console.log(JSON.stringify(plan, null, 2));
```

- `magiConsult` / `magiPlan` / `magiReview` / `magiVeto` が同じシグネチャで使えます
- Python版とのパリティは `npm run parity`（52ケースの同一入力diff）で確認済み
- ライブ動作確認は `npm run smoke`（実APIで全機能を実行）

---

## Python版（OpenCode MCP）との関係

| 項目 | Python版 (magi-mcp) | 本拡張 |
|---|---|---|
| 実行形態 | OpenCodeのMCPツール | VSCode拡張 + Nodeスクリプト |
| 設定 | `.env.local` / 環境変数 | 同じ.env.local + SecretStorage + settings.json |
| 失敗時 | fail-fast（全体エラー） | ユニット単位に正規化、残りは続行 |
| veto | BALTHASAR失敗=全体エラー | BALTHASAR失敗=REJECT（fail-safe） |
| 推論モデル | `max_tokens=1600` で空本文のバグあり | ユニット別maxTokens（12000）で解決 |
| UI | なし（MCPツール結果） | パレット/キーバインド/右クリック/ステータスバー + Markdown |

同じ`.env.local`を共有するので、OpenCode側とVSCode側を並行利用できます。

---

## 開発者向け

```powershell
npm install                    # コア+テスト環境
npm install --prefix extension # 拡張ビルド環境
npm run build                  # コアのtscビルド (dist/)
npm test                       # 全テスト（95件・オフライン）
npm run parity                 # Python実装との同一入力diff（52ケース）
npm run smoke                  # 実APIで全機能のライブ検証（SMOKE_REVIEW_ONLY=1 で review/veto のみ）
npm run ext:typecheck          # 拡張の型チェック
npm run ext:build              # esbuildで extension/out/extension.js を生成
npm run ext:package            # vsixパッケージング
```

構成:

```
src/core/            vscode非依存コア
  json.ts            JSON抽出（Python実装と完全パリティ）
  envfile.ts         .env.local パーサ（完全パリティ）
  config.ts          ユニット設定・maxTokensクランプ
  prompts.ts         3ユニットのロールプロンプト
  engine.ts          consult/plan/review/veto（allSettled正規化・fail-safe）
  veto.ts / review.ts  多数決・指摘統合の純関数
src/providers/       OpenAI互換fetchクライアント（https強制・マスキング）
extension/           VSCode拡張シェル（パレット/SecretStorage/Markdown出力）
scripts/             parity.py(期待値計算)/parity.mjs/live-smoke.mjs
test/                コアのvitest
extension/test/      拡張のvitest（vscodeモック・フェイクfetch）
```

### トラブルシューティング

| 症状 | 原因と対処 |
|---|---|
| `APIキーが未設定: ...` | キー未登録。「MAGI: APIキーを設定」または`.env.local`にキーを記載 |
| `（注意: envFileが読めません: ...）` | `magi.envFile` のパスが存在しない。パス確認 |
| `HTTP 401` | APIキー不正。SecretStorageに古いキーが残っていないか出力ログの `[config]` で確認 |
| `HTTP 403`（BALTHASAR） | OpenCode **Go** 契約が必要。Console側で確認 |
| `HTTP 429 / 503 overloaded` | レート制限/プロバイダ過負荷。少し待って再実行（他ユニットの結果は失われない） |
| `model returned empty content (finish_reason=length)` | maxTokens不足。`magi.<unit>.maxTokens` を上げる（推論モデルは自動で12000に持ち上がる） |
| `baseUrl must be https://` | 設定したbaseUrlがhttp。httpsに変更（localhostは例外） |
| レイテンシが長い | 3ユニット並列+統合で最遅ユニット律速。`magi.timeoutMs` とモデル変更で調整 |

### FAQ

**Q. サイドパネル（審議室UI）は？**
MAGIに相談したところ「コマンドパレット先行、サイドパネルは履歴・常時参照の需要が
実利用ログで具体化してから」という結論になったため、今は実装していません。
要望が固まったら次フェーズで追加予定です。

**Q. なぜ結果がMarkdownタブなの？**
検索・コピー・差分確認・コミット・根拠追跡が全部使えるから。Webviewだと
CSPやサニタイズの保守コストが1人開発には過剰という判断です。

**Q. コストは？**
consultは4呼び出し（3ユニット+CASPERによる統合）、plan/review/vetoは3呼び出しです。
破壊的操作前のvetoは日常使いせず、本当に危ない操作の前にだけ使うのが意図です。
