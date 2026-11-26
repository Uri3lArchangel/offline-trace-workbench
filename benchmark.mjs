import { ingest } from './dist/trace-core.js';
const N = 100_000;
const base = Date.UTC(2026, 0, 1);
const encoder = new TextEncoder();
async function* records() {
  for (let start = 0; start < N; start += 200) {
    let chunk = '';
    for (let i = start; i < Math.min(start + 200, N); i++) {
      const offset = (i * 11939) % N;
      chunk += JSON.stringify({
        timestamp: new Date(base + offset * 1000).toISOString(),
        traceId: 'trace-' + (i % 624), level: 'info', message: 'Synthetic local timing event ' + i,
      }) + '\n';
    }
    yield encoder.encode(chunk);
  }
}
const start = performance.now();
const { index, bytes } = await ingest(records());
const elapsed = performance.now() - start;
let matched = 0;
const queryStart = performance.now();
for (let i = 0; i < 10_000; i++) {
  const from = base + (i % 1000) * 1000;
  const query = index.query({ from, until: from + 15_000_000, traceId: 'trace-' + (i % 624), limit: 10 });
  matched += query.total;
}
console.log(JSON.stringify({
  node: process.version, platform: process.platform + '-' + process.arch,
  rows: index.size, bytes, trials: 10_000, matched,
  generationPlusIngestAndIndexMs: Number(elapsed.toFixed(1)),
  indexedLookupPlusResultCopyMs: Number((performance.now() - queryStart).toFixed(1)),
}, null, 2));
