export type RecordRow = {
  time: number;
  traceId: string;
  level: string;
  message: string;
};

export type Query = {
  from?: number;
  until?: number;
  traceId?: string;
  limit?: number;
  offset?: number;
};

export type Limits = { maxLineBytes: number; maxRows: number; maxFileBytes: number };
export const defaults: Limits = {
  maxLineBytes: 16 * 1024,
  maxRows: 100_000,
  maxFileBytes: 32 * 1024 * 1024,
};

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const levels = new Set(['debug', 'info', 'warn', 'error', 'fatal']);
export function parseTime(value: string): number {
  if (!ISO.test(value)) return NaN;
  const canonical = value.includes('.') ? value.replace(/\.(\d{1,3})Z$/, (_, fraction) => '.' + fraction.padEnd(3, '0') + 'Z') : value.replace(/Z$/, '.000Z');
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical ? parsed : NaN;
}

function toRow(raw: unknown): RecordRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const { timestamp, traceId, level, message } = raw as Record<string, unknown>;
  if (typeof timestamp !== 'string' || typeof traceId !== 'string' || !ID.test(traceId) ||
    typeof level !== 'string' || !levels.has(level) || typeof message !== 'string') return null;
  const time = parseTime(timestamp);
  return Number.isFinite(time) ? { time, traceId, level, message } : null;
}

export async function ingest(
  chunks: AsyncIterable<Uint8Array>, limits: Limits = defaults
): Promise<{ index: TraceIndex; invalid: number; oversized: number; bytes: number }> {
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid ingestion limits');
  }
  const rows: RecordRow[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const line = new Uint8Array(limits.maxLineBytes);
  let bytes = 0, length = 0, invalid = 0, oversized = 0, dropping = false, first = true;
  function flush(): void {
    if (dropping) oversized++;
    else if (length > 0) {
      let row: RecordRow | null = null;
      try {
        let value = decoder.decode(line.subarray(0, length));
        if (first && value.charCodeAt(0) === 0xfeff) value = value.slice(1);
        if (/^[ \t\r]*$/.test(value)) {
          first = false;
          length = 0;
          return;
        }
        row = toRow(JSON.parse(value));
      } catch {
        // Invalid UTF-8 and invalid JSON are counted, never rendered.
      }
      if (row) {
        if (rows.length >= limits.maxRows) throw new RangeError('Valid row limit exceeded');
        rows.push(row);
      } else invalid++;
    }
    first = false;
    length = 0;
    dropping = false;
  }
  for await (const chunk of chunks) {
    bytes += chunk.length;
    if (bytes > limits.maxFileBytes) throw new RangeError('File byte limit exceeded');
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      const count = end - start;
      if (!dropping) {
        if (length + count > line.length) dropping = true;
        else {
          line.set(chunk.subarray(start, end), length);
          length += count;
        }
      }
      if (newline === -1) break;
      flush();
      start = end + 1;
    }
  }
  if (length || dropping) flush();
  return { index: new TraceIndex(rows), invalid, oversized, bytes };
}

function lowerBound(rows: readonly RecordRow[], time: number): number {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (rows[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class TraceIndex {
  private rows: RecordRow[];
  private byTrace = new Map<string, RecordRow[]>();

  constructor(rows: readonly RecordRow[]) {
    this.rows = rows.map(row => ({ ...row })).sort((a, b) => a.time - b.time);
    for (const row of this.rows) {
      const group = this.byTrace.get(row.traceId);
      if (group) group.push(row);
      else this.byTrace.set(row.traceId, [row]);
    }
  }

  get size(): number { return this.rows.length; }
  get traceCount(): number { return this.byTrace.size; }

  query({ from, until, traceId, limit = 100, offset = 0 }: Query = {}): { total: number; rows: RecordRow[] } {
    if ((from !== undefined && !Number.isFinite(from)) ||
      (until !== undefined && !Number.isFinite(until)) ||
      (from !== undefined && until !== undefined && from > until) ||
      !Number.isInteger(limit) || limit < 1 || limit > 500 ||
      !Number.isSafeInteger(offset) || offset < 0) throw new RangeError('Invalid query bounds');
    const rows = traceId ? this.byTrace.get(traceId) ?? [] : this.rows;
    const begin = from === undefined ? 0 : lowerBound(rows, from);
    const end = until === undefined ? rows.length : lowerBound(rows, until);
    const total = end - begin;
    const start = begin + Math.min(offset, total);
    return { total, rows: rows.slice(start, Math.min(end, start + limit)).map(row => ({ ...row })) };
  }
}
