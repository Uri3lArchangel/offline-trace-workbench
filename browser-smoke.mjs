import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function retry(fn) {
  let error;
  for (let i = 0; i < 80; i++) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (err) { error = err; }
    await wait(75);
  }
  throw error ?? new Error('Timed out awaiting browser state');
}
function spawnHere(command, args, env = process.env) {
  const child = spawn(command, args, { stdio: 'ignore', env });
  child.on('error', () => {});
  return child;
}
const profile = await mkdtemp(join(tmpdir(), 'offline-trace-browser-'));
const port = 8400 + (process.pid % 1000);
const url = 'http://127.0.0.1:' + port;
const server = spawnHere(process.execPath, ['serve.mjs'], { ...process.env, PORT: String(port) });
const executable = process.env.CHROMIUM ?? 'chromium';
const flags = ['--headless', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-port=0', '--user-data-dir=' + profile];
if (process.env.CHROMIUM_NO_SANDBOX === '1') flags.push('--no-sandbox');
const browser = spawnHere(executable, [...flags, 'about:blank']);
let socket;
try {
  await retry(async () => (await fetch(url)).ok);
  const portFile = await retry(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8'));
  const targets = await (await fetch('http://127.0.0.1:' + portFile.split('\n')[0] + '/json/list')).json();
  socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  function api(method, params) {
    return new Promise((resolve, reject) => {
      const token = ++id;
      const timeout = setTimeout(() => { socket.removeEventListener('message', receive); reject(new Error(method + ' timeout')); }, 3000);
      function receive(event) {
        const reply = JSON.parse(event.data);
        if (reply.id !== token) return;
        clearTimeout(timeout);
        socket.removeEventListener('message', receive);
        if (reply.error) reject(new Error(reply.error.message));
        else resolve(reply.result);
      }
      socket.addEventListener('message', receive);
      socket.send(JSON.stringify({ id: token, method, params }));
    });
  }
  async function run(expression) {
    const reply = await api('Runtime.evaluate', { expression, returnByValue: true });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.text);
    return reply.result.value;
  }
  await api('Page.navigate', { url });
  await retry(() => run("document.readyState === 'complete' && !!document.querySelector('#demo')"));
  await run("document.querySelector('#demo').click()");
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 6 of 6 matches.'"));
  assert.equal(await run("document.querySelectorAll('#rows tr').length"), 6);
  assert.match(await run("document.querySelector('#summary').textContent"), /3 traces · 1 invalid/);
  await run(`document.querySelector('[name=trace]').value = 'demo-a';
    document.querySelector('[name=from]').value = '2026-01-01T00:00:01Z';
    document.querySelector('[name=until]').value = '2026-01-01T00:00:01.101Z';
    document.querySelector('#filters').requestSubmit()`);
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 1 of 1 matches.'"));
  assert.match(await run("document.querySelector('#rows').textContent"), /Retrying inventory reservation/);
  const line = JSON.stringify({ timestamp: '2026-01-01T00:00:01Z', traceId: 'local', level: 'info', message: '<b id="should-not-exist">literal</b>' });
  await run(`const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(line)}], 'test.ndjson'));
    const chooser = document.querySelector('#file');
    chooser.files = transfer.files;
    chooser.dispatchEvent(new Event('change'));`);
  await retry(() => run("document.querySelector('#rows').textContent.includes('<b id=')"));
  assert.equal(await run("!!document.querySelector('#should-not-exist')"), false);
  const pageData = Array.from({ length: 101 }, (_, i) => JSON.stringify({
    timestamp: '2026-01-01T00:00:01Z', traceId: i === 100 ? 'late' : 'early', level: 'info', message: 'event ' + i,
  })).join('\n');
  await run(`{
    const transfer = new DataTransfer();
    transfer.items.add(new File([${JSON.stringify(pageData)}], 'pages.ndjson'));
    const chooser = document.querySelector('#file');
    chooser.files = transfer.files;
    chooser.dispatchEvent(new Event('change'));
  }`);
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 1–100 of 101 matches.'"));
  assert.equal(await run("document.querySelector('#previous').disabled"), true);
  await run("document.querySelector('#next').click()");
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 101–101 of 101 matches.'"));
  assert.equal(await run("document.querySelectorAll('#rows tr').length"), 1);
  assert.match(await run("document.querySelector('#rows').textContent"), /event 100/);
  assert.equal(await run("document.querySelector('#next').disabled"), true);
  await run("document.querySelector('#previous').click()");
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 1–100 of 101 matches.'"));
  await run("document.querySelector('[name=trace]').value = 'late'; document.querySelector('#filters').requestSubmit()");
  await retry(() => run("document.querySelector('#status').textContent === 'Showing 1 of 1 matches.'"));
  assert.equal(await run("document.querySelector('#previous').disabled && document.querySelector('#next').disabled"), true);
  await run("document.querySelector('#reset').click()");
  assert.equal(await run("document.querySelector('#status').textContent"), 'No file loaded.');
  assert.equal(await run("document.querySelector('#filter-group').disabled"), true);
  console.log('Chromium smoke passed: worker sample, exact time/trace, local File, literal rendering, filtered paging, clear');
} finally {
  socket?.close();
  const stop = child => new Promise(resolve => {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
  await Promise.all([stop(browser), stop(server)]);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
