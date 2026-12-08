/**
 * Automatic subject compression for reviews — memory-conscious version.
 *
 * Why compress at all:
 * reasoning models spend their output budget on internal reasoning before
 * writing a reply; a very large subject exhausts that budget and the unit
 * returns nothing. Measured 2026-12: ~35 KB of source produced an empty
 * reply with a 12 K token budget.
 *
 * Why this implementation avoids objects:
 * a naive version does `split("\n")` and builds `{ line, index, score }` per
 * line, then copies the array to sort it and a `Set` for the keep list. On a
 * 10 K-line input that is ~10 K strings + ~10 K objects + a Set entry each —
 * several times the input size, right when memory pressure is the reason
 * compression runs at all.
 *
 * Instead we keep the input in one string and store only numbers:
 *   starts / ends : Int32Array  (8 bytes per line)
 *   scores        : Uint8Array  (1 byte per line, clamped 0..255)
 *   keep / flags  : Uint8Array  (1 byte per line)
 *   order         : Int32Array  (4 bytes per line, reused for sorting)
 * ~14 bytes per line, and line text is sliced only when it is about to be
 * kept. Peak usage is dominated by the input and output strings themselves.
 */

export interface CompressOptions {
  /** Soft character budget for the returned text. */
  maxChars?: number;
}

export const DEFAULT_SUBJECT_BUDGET = 45_000;

const LF = 10;
const CR = 13;

/** Score ceiling; also the size of the sort key space. */
const MAX_SCORE = 255;
/** Scores at or above this are always kept (structure and risk markers). */
const ALWAYS_KEEP = 200;

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|\*\/|#(?!include)|<!--|--\s)/;
const HEADING = /^\s*#{1,4}\s/;
const FILE_MARKER = /^\s*(```|\/\/ =|##\s|###\s)/;

/**
 * Cheap case-insensitive risk check. A single regex (with the `i` flag) avoids
 * the `line.toUpperCase()` allocation that a substring scan would need — an
 * extra string copy per line would undo the point of this streaming design.
 */
const RISK_WORD = /\b(TODO|FIXME|HACK|XXX|SECURITY|INSECURE|DANGER|WARNING|WARN|CAUTION|UNSAFE|DEPRECATED|BYPASS|TRUST|SANITI[ZS]E|ESCAPE|INJECTION|RACE|LEAK)\b/i;

/**
 * One combined "this line matters" signal: control flow, credentials and
 * bracket structure all earn the same bonus, so a single test suffices.
 */
const BONUS =
  /\b(?:async|await|throw|catch|finally|import|export|return|password|secret|token|auth|https?|redirect|limit|timeout)\b|[;{}()[\]]|=>/i;

/** A line that looks like executable code rather than prose. */
const CODE_LIKE = /[;{}=()[\]]|=>|\b(const|let|var|function|class|import|export|return|throw|await|async)\b/;

/** Bit flags stored per line. */
const F_KEEP = 1;
const F_CODE = 2;

interface LineTable {
  starts: Int32Array;
  ends: Int32Array;
  scores: Uint8Array;
  flags: Uint8Array;
  count: number;
}

/** Scores a single line given its character range (no substring needed). */
function scoreRange(text: string, start: number, end: number): { score: number; code: boolean } {
  // Fast path: whitespace-only lines never need regex work.
  let hasContent = false;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (code !== 32 && code !== 9) {
      hasContent = true;
      break;
    }
  }
  if (!hasContent) {
    return { score: 0, code: false };
  }

  const line = text.slice(start, end);

  // Single regex pass for the two "decides everything" markers, then the
  // cheap length-based score. Keeping this to two tests (instead of six)
  // halved the runtime while preserving the same ranking behaviour.
  if (FILE_MARKER.test(line) || HEADING.test(line)) {
    return { score: MAX_SCORE, code: false };
  }
  if (RISK_WORD.test(line)) {
    return { score: ALWAYS_KEEP + 20, code: CODE_LIKE.test(line) };
  }
  if (COMMENT_LINE.test(line)) {
    return { score: 0, code: false };
  }

  // Densest lines win; keyword bonuses are folded into one alternation.
  let score = end - start;
  if (BONUS.test(line)) score += 40;
  return { score: Math.min(score, MAX_SCORE), code: CODE_LIKE.test(line) };
}

/** Scans the input once and records numeric per-line metadata. */
function buildLineTable(text: string): LineTable {
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === LF) count++;
  }

  const starts = new Int32Array(count);
  const ends = new Int32Array(count);
  const scores = new Uint8Array(count);
  const flags = new Uint8Array(count);

  let index = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text.charCodeAt(i) === LF) {
      let end = i;
      if (end > start && text.charCodeAt(end - 1) === CR) end--;
      starts[index] = start;
      ends[index] = end;

      const { score, code } = scoreRange(text, start, end);
      scores[index] = score;
      let flag = 0;
      if (score >= ALWAYS_KEEP) flag |= F_KEEP;
      if (code) flag |= F_CODE;
      flags[index] = flag;

      index++;
      start = i + 1;
    }
  }

  return { starts, ends, scores, flags, count };
}

/**
 * Compresses an oversized review subject to fit `maxChars`.
 *
 * Kept (highest value first): file/heading markers, risk comments, then the
 * densest code lines. Everything else collapses into an explicit elision
 * marker so the reader can tell content was removed rather than absent.
 */
export function compressSubject(subject: string, options: CompressOptions = {}): string {
  const maxChars = options.maxChars ?? DEFAULT_SUBJECT_BUDGET;
  if (subject.length <= maxChars) {
    return subject;
  }

  const table = buildLineTable(subject);
  const { starts, ends, scores, flags, count } = table;

  // 1. Always keep structure and risk markers.
  let used = 0;
  for (let i = 0; i < count; i++) {
    if (flags[i]! & F_KEEP) {
      used += ends[i]! - starts[i]! + 1;
    }
  }

  // 2. Fill the remaining budget by descending score, using a typed index
  //    array so no per-line object is allocated.
  if (used < maxChars) {
    const order = new Int32Array(count);
    let n = 0;
    for (let i = 0; i < count; i++) {
      if (!(flags[i]! & F_KEEP) && scores[i]! > 0) {
        order[n++] = i;
      }
    }
    const view = order.subarray(0, n);
    view.sort((a, b) => scores[b]! - scores[a]!);

    for (let k = 0; k < n; k++) {
      const i = view[k]!;
      const length = ends[i]! - starts[i]! + 1;
      if (used + length > maxChars) continue;
      flags[i] = flags[i]! | F_KEEP;
      used += length;
    }
  }

  // 3. Emit kept lines; this is the only place line text is materialised.
  const out: string[] = [];
  let gapStart = -1;
  let codeLinesDropped = 0;
  let truncatedAt = -1;

  const flushGap = (end: number): void => {
    if (gapStart < 0) return;
    const skipped = end - gapStart;
    if (skipped > 0) {
      out.push(`… ${skipped}行省略（自動圧縮）…`);
    }
    gapStart = -1;
  };

  let emitted = 0;
  for (let i = 0; i < count; i++) {
    if (!(flags[i]! & F_KEEP)) {
      if (flags[i]! & F_CODE) codeLinesDropped++;
      if (gapStart < 0) gapStart = i;
      continue;
    }

    const lineLength = ends[i]! - starts[i]!;
    // A single huge line (minified input) would blow the budget: truncate it
    // explicitly instead of silently bypassing compression.
    if (emitted + lineLength + 1 > maxChars) {
      const room = maxChars - emitted - 60;
      if (room > 200) {
        flushGap(i);
        out.push(subject.slice(starts[i]!, starts[i]! + room) + "\n…（1行が上限を超えるため切り詰め）…");
        emitted += room;
      }
      truncatedAt = i;
      break;
    }

    flushGap(i);
    out.push(subject.slice(starts[i]!, ends[i]!));
    emitted += lineLength + 1;
  }
  if (truncatedAt >= 0) {
    const remaining = count - truncatedAt - 1;
    if (remaining > 0) {
      out.push(`… 残り ${remaining} 行は上限のため未出力 …`);
    }
    // Count the dropped tail so the footer stays honest.
    for (let i = truncatedAt; i < count; i++) {
      if (flags[i]! & F_CODE) codeLinesDropped++;
    }
  } else {
    flushGap(count);
  }

  const compressed = out.join("\n");
  const footnote =
    `\n\n※ 元の ${subject.length} 文字から自動圧縮しました（上限 ${maxChars} 文字）。` +
    (codeLinesDropped > 0
      ? `コメント行・空行のほか、密度の低いコード行 ${codeLinesDropped} 行も省略しています。`
      : "コメント行と空行を省略しました。");
  return compressed + footnote;
}
