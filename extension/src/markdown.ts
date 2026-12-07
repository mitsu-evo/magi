import type {
  ConsultResult,
  PlanResult,
  ReviewResult,
  UnitId,
  VetoResult,
} from "../../src/core/types.js";

const UNIT_LABEL: Record<UnitId, string> = {
  MELCHIOR: "MELCHIOR-1 (科学者)",
  BALTHASAR: "BALTHASAR-2 (母)",
  CASPER: "CASPER-3 (実用性)",
};

function header(mode: string, models: Array<{ unit: UnitId; model: string }>): string {
  const lines = [
    `# MAGI ${mode}`,
    "",
    `- 生成日時: ${new Date().toISOString()}`,
    "- ユニット: " +
      models.map((m) => `${UNIT_LABEL[m.unit]} = \`${m.model}\``).join(" / "),
    "",
  ];
  return lines.join("\n");
}

function listOf(items: unknown, title: string): string {
  if (!Array.isArray(items) || items.length === 0) {
    return "";
  }
  const lines = [`### ${title}`, ""];
  for (const item of items) {
    lines.push(`- ${typeof item === "string" ? item : JSON.stringify(item)}`);
  }
  lines.push("");
  return lines.join("\n");
}

function sectionOf(title: string, body: string): string {
  if (!body) {
    return "";
  }
  return `### ${title}\n\n${body}\n`;
}

export function renderConsult(result: ConsultResult): string {
  const s = result.synthesis;
  const parts = [
    header(
      "Consult（審議）",
      result.units.map((u) => ({ unit: u.unit, model: u.model })),
    ),
    "## 統合結論",
    "",
    sectionOf("要約", String(s.summary ?? "(なし)")),
    listOf(s.agreed, "合意点"),
    listOf(s.disagreed, "意見が割れた点"),
    sectionOf("最終推奨", String(s.recommendation ?? "")),
    "## 各ユニットの分析",
    "",
  ];
  for (const unit of result.units) {
    const r = unit.result;
    parts.push(`### ${UNIT_LABEL[unit.unit]} — \`${unit.model}\``);
    parts.push("");
    parts.push(String(r.analysis ?? "(分析なし)"));
    parts.push("");
    parts.push(listOf(r.concerns, "懸念点"));
    if (r.recommendation) {
      parts.push(sectionOf("推奨", String(r.recommendation)));
    }
    if (r.error) {
      parts.push(`> ⚠️ 呼び出し失敗: ${r.error}`);
      parts.push("");
    }
  }
  return parts.filter((p) => p !== "").join("\n");
}

export function renderPlan(result: PlanResult): string {
  const parts = [
    header(
      "Plan（立案）",
      result.plans.map((p) => ({ unit: p.unit, model: String(p.model ?? "") })),
    ),
  ];
  for (const plan of result.plans) {
    const label = UNIT_LABEL[plan.unit as UnitId];
    parts.push(`## プラン${plan.plan} — ${String(plan.plan_name ?? "(無題)")} (${label})`);
    parts.push("");
    parts.push(String(plan.summary ?? ""));
    parts.push("");
    parts.push(listOf(plan.steps, "手順"));
    parts.push(listOf(plan.pros, "利点"));
    parts.push(listOf(plan.cons, "欠点"));
    parts.push(listOf(plan.risks, "リスク"));
    if (plan.effort) {
      parts.push(`**工数**: \`${String(plan.effort)}\``);
      parts.push("");
    }
    if (plan.error) {
      parts.push(`> ⚠️ 呼び出し失敗: ${plan.error}`);
      parts.push("");
    }
  }
  return parts.filter((p) => p !== "").join("\n");
}

const SEVERITY_MARK: Record<string, string> = {
  high: "🔴",
  medium: "🟡",
  low: "🟢",
};

const SEVERITY_RANK: Record<string, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function severityOf(finding: Record<string, unknown>): number {
  return SEVERITY_RANK[String(finding.severity ?? "low")] ?? 3;
}

export function renderReview(
  result: ReviewResult,
  options: { minSeverity?: string } = {},
): string {
  const minRank = SEVERITY_RANK[String(options.minSeverity ?? "low")] ?? 2;
  const banner =
    result.overall === "critical" ? "🚨 **CRITICAL**" : result.overall === "issues" ? "⚠️ **ISSUES**" : "✅ **OK**";
  const parts = [
    header(
      "Review（審査）",
      result.units.map((u) => ({ unit: u.unit, model: u.model })),
    ),
    `## 総合判定: ${banner}（指摘 ${result.totalFindings}件）`,
    "",
  ];
  for (const unit of result.units) {
    parts.push(`## ${UNIT_LABEL[unit.unit]} — \`${unit.model}\``);
    parts.push("");
    const findings = (Array.isArray(unit.result.findings) ? unit.result.findings : [])
      .map((finding) => finding as Record<string, unknown>)
      .filter((finding) => severityOf(finding) <= minRank)
      .sort((a, b) => severityOf(a) - severityOf(b));
    if (findings.length === 0) {
      parts.push(unit.result.error ? `> ⚠️ 呼び出し失敗: ${unit.result.error}` : "指摘なし。");
      parts.push("");
      continue;
    }
    for (const finding of findings) {
      const severity = String(finding.severity ?? "low");
      const mark = SEVERITY_MARK[severity] ?? "⚪";
      parts.push(`### ${mark} [${severity}] ${String(finding.title ?? "(無題)")}`);
      parts.push("");
      if (finding.detail) {
        parts.push(String(finding.detail));
        parts.push("");
      }
      if (finding.suggestion) {
        parts.push(`**改善案**: ${String(finding.suggestion)}`);
        parts.push("");
      }
    }
  }
  return parts.filter((p) => p !== "").join("\n");
}

export function renderVeto(result: VetoResult): string {
  const rejected = result.verdict.startsWith("REJECT");
  const approved = result.verdict.startsWith("APPROVE");
  const banner = rejected ? "🚫 **否決**" : approved ? "✅ **承認**" : "⚖️ **デッドロック**";
  const parts = [
    header(
      "Veto（否決ゲート）",
      Object.entries(result.votes).map(([unit, vote]) => ({
        unit: unit as UnitId,
        model: "",
      })),
    ),
    `## 判定: ${banner}`,
    "",
    `\`${result.verdict}\``,
    "",
    "| ユニット | 投票 | 根拠 |",
    "|---|---|---|",
  ];
  for (const [unit, vote] of Object.entries(result.votes)) {
    const reason = String(vote.reason ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
    parts.push(`| ${UNIT_LABEL[unit as UnitId]} | ${vote.vote} | ${reason} |`);
  }
  parts.push("");
  if (rejected) {
    parts.push("> BALTHASAR（安全担当）の一票否決が発動しました。実行しないでください。");
    parts.push("");
  }
  return parts.join("\n");
}
