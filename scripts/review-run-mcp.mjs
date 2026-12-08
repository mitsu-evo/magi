/**
 * Runs magi_review over the MCP server (real tool call through stdio).
 * The subject contains actual source excerpts, not summaries, so the units
 * see the real code.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import * as fs from "node:fs";
import * as path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const serverEntry = path.join(root, "dist", "mcp", "server.js");

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf-8");

/**
 * Trim comment-only lines and collapse blank lines so large files fit the
 * reasoning budget of the units. Code itself is untouched.
 */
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

const SUBJECT = `# 審査対象: MAGI のAPI呼び出しと機密の扱い

## 設計（要約）
- OpenAI互換APIを fetch で直接呼ぶ。キーは 環境変数 > .env.local、拡張では SecretStorage が最優先
- https強制（loopbackのみhttp許可）。エラー本文はマスク。空本文は失敗扱い
- maxTokensは席ごとにクランプ。veto は第二席の応答不能なら REJECT

## 重点
1. APIキーの漏えい経路（ヘッダ付与条件・例外メッセージ・ログ）
2. https強制の抜け道（URL解釈・リダイレクト・ホスト表記の揺れ）
3. マスク処理の十分性
4. タイムアウトとリソース解放
5. レスポンス検証と巨大レスポンス

## src/providers/openaiCompatible.ts
\`\`\`ts
${compact("src/providers/openaiCompatible.ts")}
\`\`\`

## src/core/config.ts
\`\`\`ts
${compact("src/core/config.ts")}
\`\`\`
`;

console.log(`subject chars: ${SUBJECT.length}`);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverEntry, "--transport", "stdio"],
  stderr: "pipe",
});
const client = new Client({ name: "magi-review-runner", version: "1.0.0" });
await client.connect(transport);

const result = await client.callTool(
  {
    name: "magi_review",
    arguments: {
      subject: SUBJECT,
      focus:
        "セキュリティ（MCPサーバーの認証・入力検証・情報漏えい・暗号の使い方）、APIキーの取り扱い、" +
        "メモリ効率（大きな入力の扱い・リソース解放・リーク）、並行性。実運用で危険な順に。",
    },
  },
  undefined,
  { timeout: 900_000, maxTotalTimeout: 900_000 },
);

const text = result.content?.[0]?.type === "text" ? result.content[0].text : "{}";
fs.writeFileSync(
  path.join(process.env.TEMP ?? ".", "magi_review_mcp_result.json"),
  text,
  "utf-8",
);
const parsed = JSON.parse(text);
console.log("overall:", parsed.overall, "findings:", parsed.totalFindings);
for (const unit of parsed.units ?? []) {
  const count = Array.isArray(unit.result?.findings) ? unit.result.findings.length : 0;
  console.log(`  ${unit.unit}: ${unit.result?.overall} findings=${count}${unit.result?.error ? ` error=${unit.result.error}` : ""}`);
}
await client.close();
