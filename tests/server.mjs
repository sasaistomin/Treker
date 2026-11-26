// Мини-сервер для тестов: отдаёт index.html из корня проекта.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4173);

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path !== '/' && path !== '/index.html') { res.writeHead(404).end(); return; }
  try {
    const html = await readFile(join(root, 'index.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(html);
  } catch (e) { res.writeHead(500).end(String(e)); }
}).listen(port, () => console.log(`http://localhost:${port}`));
