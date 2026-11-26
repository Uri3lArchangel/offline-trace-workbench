import { stripTypeScriptTypes } from 'node:module';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';

await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
for (const name of ['trace-core', 'trace-worker', 'app']) {
  const input = await readFile(new URL('./' + name + '.ts', import.meta.url), 'utf8');
  await writeFile(new URL('./dist/' + name + '.js', import.meta.url), stripTypeScriptTypes(input));
}
for (const name of ['index.html', 'styles.css', 'fixture.ndjson']) {
  await copyFile(new URL('./' + name, import.meta.url), new URL('./dist/' + name, import.meta.url));
}
