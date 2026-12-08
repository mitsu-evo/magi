/**
 * Probes JSON-mode support per provider with a small, realistic request.
 * Prints finish_reason, whether response_format was accepted, and a snippet
 * of the raw content so we can see how CASPER actually replies.
 */
import { loadUnitConfigs } from "../dist/index.js";

const configs = loadUnitConfigs();

const system =
  "あなたはCASPER-K。三体合議体の第三席。出力はJSONオブジェクト1つだけ。前後に文章を置かない。\n" +
  '{"findings":[{"severity":"high|medium|low","title":"短い見出し","detail":"内容","suggestion":"改善案"}],"overall":"ok|issues|critical"}';

const user =
  "## 対象\nconst x = 1; // テスト\n\n## JSONで返してください。";

async function call(unit, useJsonMode) {
  const cfg = configs[unit];
  const url = cfg.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${cfg.apiKey}`,
  };
  if (unit !== "CASPER") {
    headers["User-Agent"] = "MAGI-MCP/1.0";
    headers["x-opencode-session"] = "magi-probe";
  }
  const body = {
    model: cfg.model,
    max_tokens: Math.min(cfg.maxTokens, 4000),
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
  if (useJsonMode) {
    body.response_format = { type: "json_object" };
  }
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  if (!res.ok) {
    console.log(`  jsonMode=${useJsonMode}: HTTP ${res.status} ${text.slice(0, 200)}`);
    return;
  }
  const data = JSON.parse(text);
  const msg = data.choices?.[0]?.message ?? {};
  const content = typeof msg.content === "string" ? msg.content : "";
  const reasoning = typeof msg.reasoning_content === "string" ? msg.reasoning_content : null;
  const finish = data.choices?.[0]?.finish_reason;
  console.log(
    `  jsonMode=${useJsonMode}: finish=${finish} contentLen=${content.length}` +
      ` reasoningLen=${reasoning ? reasoning.length : 0}` +
      ` startsWith=${JSON.stringify(content.slice(0, 40))}`,
  );
}

for (const unit of ["CASPER", "MELCHIOR", "BALTHASAR"]) {
  console.log(`\n${unit} (${configs[unit].model})`);
  await call(unit, false);
  await call(unit, true);
}
