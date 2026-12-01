# Offline Trace Workbench

A TypeScript workbench for investigating structured application logs on your own machine. Open a newline-delimited JSON file, page through matching events in chronological order, and narrow the results by an exact trace ID or half-open UTC time window. No account, upload API, telemetry, or external runtime dependency.

## Run it

Requires Node.js 24+. No dependency installation is needed.

```sh
npm run build
npm run serve
```

Open **http://127.0.0.1:8044** and select **Load sample** or choose a local file. Try trace `demo-a` from `2026-01-01T00:00:01Z` until `2026-01-01T00:00:01.101Z`. You should see exactly one event: the reservation retry. The bundled fixture is synthetic and includes one intentionally invalid record.

### Input contract

One JSON object per line. Required keys:

```json
{"timestamp":"2026-01-01T00:00:01.001Z","traceId":"demo-a","level":"warn","message":"Retrying inventory reservation"}
```

Timestamps must be UTC with a trailing `Z` and optional 1–3 fractional digits. Trace IDs use 1–128 ASCII letters, digits, underscores, or hyphens. Levels are `debug`, `info`, `warn`, `error` or `fatal`. Unknown fields are discarded. Blank lines are ignored; invalid UTF-8, invalid JSON, and schema failures are counted; oversized lines are separately counted and discarded. Limits: 32 MiB total, 16 KiB per physical line, 100,000 valid records. Exceeding a file or row limit fails ingestion instead of silently showing a partial index.

## Design

- A dedicated browser worker reads the selected `File` as a byte stream. One fixed-size pending-line buffer handles chunk splits, including multibyte UTF-8, and drops oversize lines without allocating the whole line. The parsed index is still held in memory; this is not a disk-backed multi-gigabyte viewer.
- Valid records are stably sorted once by time in O(n log n). A map builds per-trace arrays in O(n) using references to the same rows. Queries use two binary lower-bound searches over the selected array, then copy only the requested page: O(log m + k), with at most 100 rows crossing into the UI per page. Equal-time records retain original order.
- Only bounded results cross the worker boundary. Replacing or clearing a file terminates the worker, and stale query responses are ignored. Log messages render as plain text, never as HTML.
- No persistence. Refreshing closes the view; the static loopback server serves app assets and the synthetic fixture only. Hosting it on another origin or modifying its code changes the trust assumptions.

## Verification

```sh
npm test
npm run bench
node browser-smoke.mjs
```

The unit suite covers split UTF-8, BOM/CRLF, malformed and oversize records, parsing limits, date validation, exact cap boundaries, deterministic tie ordering, and filtered lookup. The browser smoke script requires Chromium and checks the real module worker, sample ingest, date/trace lookup, literal log rendering, a two-page local file, filter reset and clear. Set `CHROMIUM` to its executable path if needed. It was **not** completed in the authoring container: its Chromium launcher pointed to a missing binary. The DOM uses labeled controls, live status, semantic table headers, and visible keyboard focus; assistive-technology testing remains open.

One Linux x64 run (Node v24.22.3) processed 100,000 generated records / 12,471,180 bytes in **483.4 ms** including synthetic data generation, parsing and indexing. The same run completed 10,000 indexed trace/time lookups and bounded result copies in **21.5 ms**. These are local Node measurements, not a browser or production SLA. The build strips type annotations using Node's experimental TypeScript API; it does not run a static type checker.

## Authorship

Portfolio lab using synthetic data, not a production deployment.
