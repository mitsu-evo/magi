/**
 * Measures peak memory and time for compressSubject at realistic sizes.
 *
 * Reality check: the MCP schema caps `subject` at 60,000 characters, so the
 * compressor never sees more than that. Benchmarks therefore use the actual
 * bound, plus a 4x safety margin for callers that bypass the schema.
 *
 *   node --expose-gc scripts/compress-bench.mjs
 */
import { compressSubject } from "../dist/index.js";

const gc = () => globalThis.gc?.();
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

function naiveCompress(subject, maxChars) {
  const lines = subject.split(/\r?\n/);
  const rated = lines.map((line, index) => ({ line, index, score: line.trim().length }));
  const keep = new Set();
  let used = 0;
  for (const item of [...rated].sort((a, b) => b.score - a.score)) {
    if (used + item.line.length > maxChars) continue;
    keep.add(item.index);
    used += item.line.length;
  }
  return lines.filter((_, i) => keep.has(i)).join("\n");
}

function makeInput(targetChars, lineChars = 40) {
  const out = [];
  let total = 0;
  let i = 0;
  while (total < targetChars) {
    let line;
    if (i % 17 === 0) line = "# File section " + i;
    else if (i % 11 === 0) line = "// SECURITY: never trust input " + i;
    else if (i % 3 === 0) line = `const value${i} = await compute(input, token);`;
    else line = `// filler comment ${i}`;
    line = line.padEnd(lineChars, " ");
    out.push(line);
    total += line.length + 1;
    i++;
  }
  return out.join("\n");
}

// Average of several runs to smooth GC noise.
function measure(fn, runs = 7) {
  let best = Infinity;
  let heap = Infinity;
  for (let r = 0; r < runs; r++) {
    gc();
    const before = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    fn();
    const t1 = performance.now();
    const after = process.memoryUsage().heapUsed;
    best = Math.min(best, t1 - t0);
    heap = Math.min(heap, after - before);
  }
  return { ms: best, heap };
}

for (const target of [60_000, 240_000]) {
  const input = makeInput(target);
  const lines = input.split("\n").length;
  console.log(`\n=== ${kb(Buffer.byteLength(input))} input / ${lines} lines ===`);

  const stream = measure(() => compressSubject(input));
  const naive = measure(() => naiveCompress(input, 45_000));
  console.log(`  stream : ${stream.ms.toFixed(2)} ms  heap=${kb(stream.heap)}`);
  console.log(`  naive  : ${naive.ms.toFixed(2)} ms  heap=${kb(naive.heap)}`);
  console.log(
    `  → heap ${((1 - stream.heap / naive.heap) * 100).toFixed(0)}% lower, ` +
      `time ${(stream.ms / naive.ms).toFixed(2)}x`,
  );
}

// Minified single line must not bypass compression.
const minified = "const a=1;".repeat(6_000); // 60 KB
const t0 = performance.now();
const out = compressSubject(minified, { maxChars: 2000 });
const t1 = performance.now();
console.log(`\n=== minified single line (${kb(Buffer.byteLength(minified))}) ===`);
console.log(`  ${(t1 - t0).toFixed(1)} ms, out=${Buffer.byteLength(out)} bytes, capped=${Buffer.byteLength(out) < 4000}`);

