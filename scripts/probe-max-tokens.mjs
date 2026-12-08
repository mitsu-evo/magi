/**
 * Probes each provider's accepted max_tokens ceiling with a trivial prompt.
 * A too-large value is rejected with 400/422, which is free and safe to test.
 */
import { loadUnitConfigs } from "../dist/index.js";

const configs = loadUnitConfigs();
const candidates = [131072, 262144, 524288, 1048576];

async function probe(unit) {
  const cfg = configs[unit];
  const url = cfg.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const results = [];
  for (const maxTokens of candidates) {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    };
    if (unit !== "CASPER") {
      headers["User-Agent"] = "MAGI-MCP/1.0";
      headers["x-opencode-session"] = "magi-probe";
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: maxTokens,
          messages: [{ role: "user", content: "hi" }],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const text = await res.text();
      if (res.ok) {
        const data = JSON.parse(text);
        const finish = data.choices?.[0]?.finish_reason ?? "?";
        results.push(`${maxTokens}: OK (finish=${finish})`);
      } else {
        results.push(`${maxTokens}: HTTP ${res.status} ${text.slice(0, 120)}`);
        // A 4xx on max_tokens is the ceiling; stop probing upward.
        if (res.status === 400 || res.status === 422) break;
      }
    } catch (error) {
      results.push(`${maxTokens}: ERROR ${error.message}`);
      break;
    }
  }
  console.log(`\n${unit} (${cfg.model})`);
  for (const line of results) console.log("  " + line);
}

for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"]) {
  await probe(unit);
}
