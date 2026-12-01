import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ingest, parseTime } from './dist/trace-core.js';

const utf = new TextEncoder();
const record = (second, traceId = 'a', message = 'ok') =>
  JSON.stringify({ timestamp: '2026-01-01T00:00:' + second + 'Z', traceId, level: 'info', message });
async function* stream(bytes, chunk = 7) {
  for (let i = 0; i < bytes.length; i += chunk) yield bytes.subarray(i, i + chunk);
}

test('accepts UTF-8 split through a codepoint, BOM, CRLF and final line without newline', async () => {
  const content = '\ufeff' + record('00', 'a', 'Δ🙂') + '\r\n \t\r\n' + record('01');
  const { index, invalid, oversized } = await ingest(stream(utf.encode(content), 1));
  assert.equal(index.size, 2);
  assert.equal(index.query().rows[0].message, 'Δ🙂');
  assert.equal(invalid + oversized, 0);
});
test('skips oversized lines, counts invalid lines, and resumes cleanly', async () => {
  const prefix = utf.encode('x'.repeat(600) + '\n{}\n');
  const last = utf.encode('\n' + record('00'));
  const result = await ingest(stream(Buffer.concat([prefix, Uint8Array.of(255), last]), 17),
    { maxLineBytes: 128, maxRows: 4, maxFileBytes: 900 });
  assert.equal(result.invalid, 2);
  assert.equal(result.oversized, 1);
  assert.equal(result.index.size, 1);
});
test('orders out-of-order inputs and applies stable, half-open boundaries', async () => {
  const content = [record('03', 'a'), record('01', 'b'), record('01', 'a', 'first'), record('01', 'a', 'second'), record('00', 'a')].join('\n');
  const { index } = await ingest(stream(utf.encode(content)));
  const from = parseTime('2026-01-01T00:00:01Z'), until = parseTime('2026-01-01T00:00:03Z');
  assert.deepEqual(index.query({ from, until, traceId: 'a' }).rows.map(row => row.message), ['first', 'second']);
  assert.equal(index.query({ from, until, limit: 1 }).total, 3);
  assert.equal(index.query({ traceId: 'unknown' }).total, 0);
  assert.equal(index.query({ from, until: from }).total, 0);
  const result = index.query({ traceId: 'a' });
  result.rows[0].message = 'edited';
  assert.equal(index.query({ traceId: 'a' }).rows[0].message, 'ok');
});
test('rejects noncanonical, invalid calendar, reversed and nonfinite times', async () => {
  assert.ok(Number.isNaN(parseTime('2026-02-31T00:00:00Z')));
  assert.ok(Number.isNaN(parseTime('2026-01-01T24:00:00Z')));
  assert.ok(Number.isNaN(parseTime('2026-01-01T00:00:00+01:00')));
  assert.equal(parseTime('2026-01-01T00:00:00.1Z'), parseTime('2026-01-01T00:00:00.100Z'));
  const { index } = await ingest(stream(utf.encode(record('00'))));
  assert.throws(() => index.query({ from: 100, until: 10 }), /bounds/);
  assert.throws(() => index.query({ from: NaN }), /bounds/);
  assert.throws(() => index.query({ limit: 501 }), /bounds/);
});
test('fails closed when record or byte limits would be exceeded', async () => {
  const bytes = utf.encode(record('00') + '\n' + record('01'));
  await assert.rejects(ingest(stream(bytes), { maxLineBytes: 128, maxRows: 1, maxFileBytes: 4096 }), /row limit/);
  await assert.rejects(ingest(stream(bytes), { maxLineBytes: 128, maxRows: 2, maxFileBytes: 64 }), /byte limit/);
});
test('exact line cap counts complete records and drops oversized unterminated final line', async () => {
  const row = record('00');
  const result = await ingest(stream(utf.encode(row + '\n' + 'x'.repeat(row.length + 1))), {
    maxLineBytes: row.length, maxRows: 2, maxFileBytes: 4096,
  });
  assert.equal(result.index.size, 1);
  assert.equal(result.oversized, 1);
});

test('offset pages preserve equal-time order within a filtered range', async () => {
  const bytes = utf.encode([
    record('00', 'a', 'before'), record('01', 'a', 'first'),
    record('01', 'b', 'different trace'), record('01', 'a', 'second'),
    record('01', 'a', 'third'), record('02', 'a', 'after'),
  ].join('\n'));
  const { index } = await ingest(stream(bytes));
  const query = {
    from: parseTime('2026-01-01T00:00:01Z'), until: parseTime('2026-01-01T00:00:02Z'),
    traceId: 'a', limit: 2,
  };
  const first = index.query(query);
  const second = index.query({ ...query, offset: 2 });
  assert.equal(first.total, 3);
  assert.equal(second.total, 3);
  assert.deepEqual(first.rows.concat(second.rows).map(row => row.message), ['first', 'second', 'third']);
  assert.deepEqual(index.query({ ...query, offset: Number.MAX_SAFE_INTEGER }), { total: 3, rows: [] });
  for (const offset of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => index.query({ ...query, offset }), /bounds/);
  }
});
