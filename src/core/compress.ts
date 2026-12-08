/**
 * Automatic subject compression for reviews.
 *
 * Reasoning models spend their output budget on internal reasoning before
 * writing a reply; a very large subject exhausts that budget and the unit
 * returns an empty response. Measured 2026-12: ~35 KB of source resulted in
 * an empty reply with a 12 K token budget.
 *
 * Compression is structural and reversible by the reader:
 * - keep file/section markers and the largest, most code-dense lines
 * - drop comment-only lines and blank lines
 * - elide long runs with an explicit marker so nothing looks truncated
 *
 * The goal is to stay under a soft budget while preserving what a reviewer
 * needs: signatures, control flow, error handling, and security-relevant code.
 */

export interface CompressOptions {
  /** Soft character budget for the returned text. */
  maxChars?: number;
  /** Minimum length of a line worth keeping when trimming. */
  minLineChars?: number;
}

export const DEFAULT_SUBJECT_BUDGET = 45_000;

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|\*\/|#(?!include)|<!--|--\s)/;
const HEADING = /^\s*#{1,4}\s/;
const FILE_MARKER = /^\s*(```|\/\/ =|##\s|###\s)/;

/**
 * Comments that carry risk information must survive compression: dropping
 * "// SECURITY: do not trust this input" would hide exactly what a reviewer
 * needs to see.
 */
const IMPORTANT_COMMENT =
  /\b(TODO|FIXME|HACK|XXX|SECURITY|INSECURE|DANGER|WARNING|WARN|CAUTION|UNSAFE|DEPRECATED|BYPASS|TRUST|SANITI[ZS]E|ESCAPE|INJECTION|RACE|LEAK)\b/i;

/** A line that looks like executable code rather than prose. */
const CODE_LIKE = /[;{}=()[\]]|=>|\b(const|let|var|function|class|import|export|return|throw|await|async)\b/;

export function compressSubject(subject: string, options: CompressOptions = {}): string {
  const maxChars = options.maxChars ?? DEFAULT_SUBJECT_BUDGET;
  if (subject.length <= maxChars) {
    return subject;
  }

  const lines = subject.split(/\r?\n/);
  let codeLinesDropped = 0;
  const score = (line: string): number => {
    if (FILE_MARKER.test(line) || HEADING.test(line)) return 100;
    // Risk-carrying comments always survive.
    if (IMPORTANT_COMMENT.test(line)) return 100;
    if (COMMENT_LINE.test(line)) return 0;
    if (line.trim() === "") return 0;
    // Code signals that matter to a reviewer.
    let value = line.trim().length;
    if (/\b(async|await|throw|catch|finally|import|export|return)\b/.test(line)) value += 40;
    if (/\b(password|secret|token|key|auth|https?|redirect|limit|timeout|max|min)\b/i.test(line)) value += 60;
    if (/(<\/?|\{\s*$|\}\s*$)/.test(line)) value += 20;
    return value;
  };

  const rated = lines.map((line, index) => ({ line, index, score: score(line) }));
  const keep = new Set<number>();
  let used = 0;

  // Always keep structural markers, then fill with the highest-value lines.
  for (const item of rated) {
    if (item.score >= 100) {
      keep.add(item.index);
      used += item.line.length + 1;
    }
  }
  for (const item of [...rated].sort((a, b) => b.score - a.score)) {
    if (item.score === 0 || keep.has(item.index)) continue;
    if (used + item.line.length + 1 > maxChars) continue;
    keep.add(item.index);
    used += item.line.length + 1;
  }

  const out: string[] = [];
  let gapStart: number | null = null;
  const flushGap = (end: number) => {
    if (gapStart === null) return;
    const count = end - gapStart;
    if (count > 0) {
      out.push(`… ${count}行省略（自動圧縮）…`);
    }
    gapStart = null;
  };

  for (let i = 0; i < lines.length; i++) {
    if (keep.has(i)) {
      flushGap(i);
      out.push(lines[i]!);
    } else {
      const line = lines[i]!;
      if (line.trim() !== "" && !COMMENT_LINE.test(line) && CODE_LIKE.test(line)) {
        codeLinesDropped++;
      }
      if (gapStart === null) {
        gapStart = i;
      }
    }
  }
  flushGap(lines.length);

  const compressed = out.join("\n");
  // The footer must describe what actually happened: code lines can be
  // dropped too, so say so instead of claiming only comments were removed.
  const footnote =
    `\n\n※ 元の ${subject.length} 文字から自動圧縮しました（上限 ${maxChars} 文字）。` +
    (codeLinesDropped > 0
      ? `コメント行・空行のほか、密度の低いコード行 ${codeLinesDropped} 行も省略しています。`
      : "コメント行と空行を省略しました。");
  return compressed + footnote;
}
