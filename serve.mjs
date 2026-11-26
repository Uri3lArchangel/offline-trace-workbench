import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const files = new Map([
  ['/', ['index.html', 'text/html']], ['/index.html', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']], ['/trace-core.js', ['trace-core.js', 'text/javascript']],
  ['/trace-worker.js', ['trace-worker.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']], ['/fixture.ndjson', ['fixture.ndjson', 'application/x-ndjson']],
]);
const port = Number(process.env.PORT ?? 8044);
createServer(async (request, response) => {
  const item = files.get(request.url);
  if (!item || request.method !== 'GET') return response.writeHead(404).end('Not found');
  try {
    const data = await readFile(new URL('./dist/' + item[0], import.meta.url));
    response.writeHead(200, { 'Content-Type': item[1] + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' }).end(data);
  } catch {
    response.writeHead(500).end('Build the app with npm run build before serving.');
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
