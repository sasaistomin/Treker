// Мини-сервер для тестов и локального просмотра: отдаёт файлы приложения из корня проекта.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4173);
// Отдаём только файлы приложения — не весь проект
const ALLOWED = /^\/(index\.html|sw\.js|manifest\.webmanifest|icons\/[a-z0-9-]+\.png)$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

let swBump = 0; // только для тестов: имитация выхода новой версии

createServer(async (req, res) => {
  let path = new URL(req.url, 'http://x').pathname;
  if (path === '/__test/bump-sw' && req.method === 'POST') { swBump++; res.writeHead(204).end(); return; }
  if (path === '/') path = '/index.html';
  if (!ALLOWED.test(path)) { res.writeHead(404).end(); return; }
  try {
    let body = await readFile(join(root, normalize(path)));
    if (path === '/sw.js' && swBump) body = Buffer.concat([body, Buffer.from(`\n// test bump ${swBump}\n`)]);
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end(); }
}).listen(port, () => console.log(`http://localhost:${port}`));
