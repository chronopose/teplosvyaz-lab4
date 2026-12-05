import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const source = new URL('../public/', import.meta.url);
const target = new URL('../dist/', import.meta.url);

await mkdir(target, { recursive: true });
for (const name of ['style.css', 'game.js', 'connection.js']) {
  await copyFile(new URL(name, source), new URL(name, target));
}
const html = await readFile(new URL('index.html', source), 'utf8');
await writeFile(new URL('index.html', target), html.replace('<body>', '<body data-static-site>'));
await writeFile(new URL('.nojekyll', target), '');
