import { defaults, ingest } from './trace-core.js';
import type { Query, TraceIndex } from './trace-core.js';

type Inbound =
  | { kind: 'file'; file: File }
  | { kind: 'query'; id: number; query: Query };

let index: TraceIndex | undefined;
let started = false;
async function* readFile(file: File): AsyncGenerator<Uint8Array> {
  const reader = file.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    try { await reader.cancel(); } finally { reader.releaseLock(); }
  }
}

self.addEventListener('message', async ({ data }: MessageEvent<Inbound>) => {
  try {
    if (data.kind === 'file' && !started) {
      started = true;
      if (data.file.size > defaults.maxFileBytes) throw new RangeError('Files must be 32 MiB or smaller');
      const result = await ingest(readFile(data.file));
      index = result.index;
      self.postMessage({
        kind: 'ready', rows: index.size, traces: index.traceCount,
        invalid: result.invalid, oversized: result.oversized,
      });
    } else if (data.kind === 'query' && index) {
      self.postMessage({ kind: 'results', id: data.id, ...index.query(data.query) });
    }
  } catch (error) {
    self.postMessage({
      kind: 'error', id: data.kind === 'query' ? data.id : undefined,
      message: error instanceof Error ? error.message : 'Unexpected error',
    });
  }
});
