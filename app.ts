import { parseTime } from './trace-core.js';
import type { Query, RecordRow } from './trace-core.js';

const file = document.querySelector<HTMLInputElement>('#file')!;
const demo = document.querySelector<HTMLButtonElement>('#demo')!;
const reset = document.querySelector<HTMLButtonElement>('#reset')!;
const form = document.querySelector<HTMLFormElement>('#filters')!;
const filters = document.querySelector<HTMLFieldSetElement>('#filter-group')!;
const rows = document.querySelector<HTMLTableSectionElement>('#rows')!;
const status = document.querySelector<HTMLElement>('#status')!;
const summary = document.querySelector<HTMLElement>('#summary')!;
const previous = document.querySelector<HTMLButtonElement>('#previous')!;
const nextPage = document.querySelector<HTMLButtonElement>('#next')!;
const PAGE_SIZE = 100;
let worker: Worker | undefined;
let request = 0, source = 0;
let activeQuery: Query | undefined;
let offset = 0;

type Result =
  | { kind: 'ready'; rows: number; traces: number; invalid: number; oversized: number }
  | { kind: 'results'; id: number; total: number; rows: RecordRow[] }
  | { kind: 'error'; id?: number; message: string };

function setPageButtons(hasPrevious = false, hasNext = false): void {
  previous.disabled = !hasPrevious;
  nextPage.disabled = !hasNext;
}

function clear(): void {
  source++;
  worker?.terminate();
  worker = undefined;
  activeQuery = undefined;
  offset = 0;
  setPageButtons();
  summary.textContent = '';
  rows.replaceChildren();
  filters.disabled = true;
  form.reset();
}

function load(input: File): void {
  clear();
  status.textContent = 'Reading ' + input.name + ' locally…';
  const next = new Worker(new URL('./trace-worker.js', import.meta.url), { type: 'module' });
  worker = next;
  next.addEventListener('error', () => {
    if (worker !== next) return;
    clear();
    status.textContent = 'Could not start or run the local file reader.';
  });
  next.addEventListener('message', (event: MessageEvent<Result>) => {
    if (worker !== next) return;
    const data = event.data;
    if (data.kind === 'ready') {
      summary.textContent = data.rows + ' indexed rows across ' + data.traces + ' traces · ' +
        data.invalid + ' invalid · ' + data.oversized + ' oversized';
      filters.disabled = false;
      query();
    } else if (data.kind === 'error' && (data.id === undefined || data.id === request)) {
      status.textContent = data.message;
    } else if (data.kind === 'results' && data.id === request) {
      const body = document.createDocumentFragment();
      for (const row of data.rows) {
        const element = document.createElement('tr');
        for (const value of [new Date(row.time).toISOString(), row.level, row.traceId, row.message]) {
          const cell = document.createElement('td');
          cell.textContent = value;
          element.append(cell);
        }
        body.append(element);
      }
      rows.replaceChildren(body);
      setPageButtons(offset > 0, offset + data.rows.length < data.total);
      status.textContent = data.total > PAGE_SIZE
        ? 'Showing ' + (offset + 1) + '–' + (offset + data.rows.length) + ' of ' + data.total + ' matches.'
        : 'Showing ' + data.rows.length + ' of ' + data.total + ' matches.';
    }
  });
  next.postMessage({ kind: 'file', file: input });
}

function query(): void {
  if (!worker) return;
  ++request; // Invalidate an in-flight page even if new bounds fail validation.
  activeQuery = undefined;
  offset = 0;
  setPageButtons();
  const formData = new FormData(form);
  const from = String(formData.get('from') ?? '').trim();
  const until = String(formData.get('until') ?? '').trim();
  const traceId = String(formData.get('trace') ?? '').trim();
  const bounds: Query = { limit: PAGE_SIZE, traceId: traceId || undefined };
  if (from) bounds.from = parseTime(from);
  if (until) bounds.until = parseTime(until);
  rows.replaceChildren();
  if ((bounds.from !== undefined && !Number.isFinite(bounds.from)) ||
      (bounds.until !== undefined && !Number.isFinite(bounds.until))) {
    status.textContent = 'Enter UTC times like 2026-01-01T00:00:00Z.';
    return;
  }
  activeQuery = bounds;
  showPage(0);
}

function showPage(start: number): void {
  if (!worker || !activeQuery) return;
  setPageButtons();
  offset = start;
  rows.replaceChildren();
  status.textContent = 'Loading matching rows…';
  worker.postMessage({ kind: 'query', id: ++request, query: { ...activeQuery, offset } });
}
previous.addEventListener('click', () => showPage(Math.max(0, offset - PAGE_SIZE)));
nextPage.addEventListener('click', () => showPage(offset + PAGE_SIZE));
form.addEventListener('submit', event => { event.preventDefault(); query(); });
file.addEventListener('change', () => {
  if (file.files?.[0]) load(file.files[0]);
  file.value = '';
});
reset.addEventListener('click', () => { clear(); status.textContent = 'No file loaded.'; });
demo.addEventListener('click', async () => {
  clear();
  const generation = source;
  status.textContent = 'Loading bundled sample…';
  try {
    const response = await fetch('./fixture.ndjson');
    if (!response.ok) throw new Error();
    const content = await response.blob();
    if (generation === source) load(new File([content], 'fixture.ndjson'));
  } catch {
    if (generation === source) status.textContent = 'Could not load the bundled sample.';
  }
});
