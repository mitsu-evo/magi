/**
 * Review run #3 — focuses on the areas changed since the previous audit:
 * JSON reliability, compression, HTTP hardening, and the config/precedence
 * logic that operators actually touch.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf-8");
const compact = (rel) =>
  read(rel)
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (t === "") return false;
      if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("*/")) return false;
      return true;
    })
    .join("\n");

const SUBJECT = `# 審査対象: MAGI — JSON信頼性とHTTP堅牢化の追加分

## 設計（要約）
- 3体合議を MCP(stdin/stdout + Streamable HTTP) と VSCode拡張から使う
- 各席は OpenAI互換APIへ fetch で直接アクセス。キーは env > .env.local、拡張は SecretStorage 優先
- JSON強制: response_format json_object（既定ON）→ 失敗時1回リトライ → フェンス/バランス/切り詰め修復 → スキーマ正規化
- 大入力は 45,000 文字予算へ自動圧縮（見出し優先、省略は明示）
- HTTP: Host/Origin検証、Bearer(非loopback必須)、本文2MB上限、同時4件、shutdown drain
- 失敗時: veto は第二席が応答不能/解析不能なら REJECT。空本文は失敗扱い

## 重点
1. JSON修復・リトライで **不正データを「正しい」と誤認する経路**がないか（fail-safeとの整合）
2. 自動圧縮が **重要な危険コードを落として審査を無効化**しないか
3. HTTP: 認証・Host/Origin検証の抜け道、資源解放、エラー時の漏えい
4. 設定の優先順位と既定値（席ごとのmaxTokens / jsonMode）の妥当性
5. メモリ効率（大きな入力・応答の扱い）

## src/core/json.ts
\`\`\`ts
${compact("src/core/json.ts")}
\`\`\`

## src/core/review.ts
\`\`\`ts
${compact("src/core/review.ts")}
\`\`\`

## src/core/compress.ts
\`\`\`ts
${compact("src/core/compress.ts")}
\`\`\`

## src/core/config.ts
\`\`\`ts
${compact("src/core/config.ts")}
\`\`\`

## src/mcp/server.ts (HTTP部分のみ)
\`\`\`ts
${compact("src/mcp/server.ts").split("async function runHttp")[1] ?? ""}
\`\`\`
`;

console.log(`subject chars: ${SUBJECT.length}`);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "dist", "mcp", "server.js"), "--transport", "stdio"],
  stderr: "pipe",
});
const client = new Client({ name: "magi-review-3", version: "1.0.0" });
await client.connect(transport);

const result = await client.callTool(
  {
    name: "magi_review",
    arguments: {
      subject: SUBJECT,
      focus:
        "JSON自動修復・リトライ・圧縮が誤った安心感を生まないか最優先。次にHTTPの認証・検証の抜け道、" +
        "設定既定値の危険性、メモリ効率。実害の大きい順に。",
    },
  },
  undefined,
  { timeout: 900_000, maxTotalTimeout: 900_000 },
);

const text = result.content[0].text;
fs.writeFileSync(path.join(process.env.TEMP ?? ".", "magi_review_3.json"), text, "utf-8");
const parsed = JSON.parse(text);
console.log(`overall=${parsed.overall} findings=${parsed.totalFindings}`);
for (const unit of parsed.units ?? []) {
  const n = Array.isArray(unit.result?.findings) ? unit.result.findings.length : 0;
  console.log(`  ${unit.unit}: ${unit.result?.overall} findings=${n}${unit.result?.error ? " error=" + unit.result.error : ""}`);
}

const sev = { high: 0, medium: 0, low: 0 };
for (const unit of parsed.units ?? []) {
  for (const finding of unit.result?.findings ?? []) {
    sev[finding.severity] = (sev[finding.severity] ?? 0) + 1;
  }
}
console.log("severity:", JSON.stringify(sev));
await client.close();
