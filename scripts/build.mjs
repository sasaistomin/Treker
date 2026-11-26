// Сборка: встраивает в index.html всё, что раньше грузилось с CDN,
// чтобы приложение работало без интернета (на экране «Домой» iPhone).
//   • Tailwind CSS — только используемые классы
//   • иконки FontAwesome — как SVG-маски (только используемые)
//   • Chart.js
// Плюс обновляет версию кэша в sw.js. Запуск: npm run build
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';

const require = createRequire(import.meta.url);
const { fas } = require('@fortawesome/free-solid-svg-icons');
const ROOT = new URL('..', import.meta.url);
const file = new URL('index.html', ROOT);

const html = await readFile(file, 'utf8');
const region = (name) => new RegExp(`(<!-- inline:${name} -->)[\\s\\S]*?(<!-- /inline:${name} -->)`);
for (const name of ['css', 'chartjs']) if (!region(name).test(html)) throw new Error(`Нет маркеров inline:${name} в index.html`);

// Исходник без сгенерированных блоков — по нему ищем используемые классы и иконки
const source = html.replace(region('css'), '$1$2').replace(region('chartjs'), '$1$2');

/* ---------- Tailwind ---------- */
const tw = await postcss([tailwindcss({
  content: [{ raw: source, extension: 'html' }],
  darkMode: 'class',
  theme: { extend: {} },
})]).process('@tailwind base;@tailwind components;@tailwind utilities;', { from: undefined });
let css = tw.css
  .replace(/\/\*[\s\S]*?\*\//g, '')
  // Размеры текста масштабируются вместе с «Размером текста» iOS (переменная --fs)
  .replace(/font-size:\s*([\d.]+)px/g, 'font-size:calc($1px * var(--fs, 1))')
  .replace(/\s*\n\s*/g, ' '); // только переносы строк — пробелы в селекторах и пустых --tw-* значимы

/* ---------- Иконки ---------- */
const byName = new Map();
for (const def of Object.values(fas)) {
  byName.set(def.iconName, def);
  for (const alias of def.icon[2] || []) if (typeof alias === 'string') byName.set(alias, def);
}
const used = [...new Set([...source.matchAll(/\bfa-([a-z0-9]+(?:-[a-z0-9]+)*)/g)].map(m => m[1]))]
  .filter(n => n !== 'solid');
const missing = [];
let iconCss = '';
for (const name of used.sort()) {
  const def = byName.get(name);
  if (!def) { missing.push(name); continue; }
  const [w, h, , , path] = def.icon;
  const d = Array.isArray(path) ? path.join(' ') : path;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}'><path d='${d}'/></svg>`;
  iconCss += `.fa-${name}{--fa:url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}")}`;
}
if (missing.length) console.warn('⚠️  Иконки не найдены в FontAwesome:', missing.join(', '));

/* ---------- Chart.js ---------- */
const chartJs = (await readFile(new URL('node_modules/chart.js/dist/chart.umd.js', ROOT), 'utf8')).replace(/<\/script/gi, '<\\/script');

/* ---------- Запись ---------- */
const out = html
  .replace(region('css'), (_, a, b) => `${a}<style>${css}${iconCss}</style>${b}`)
  .replace(region('chartjs'), (_, a, b) => `${a}<script>${chartJs}</script>${b}`);
await writeFile(file, out);

// Версия кэша Service Worker = хеш приложения: новая сборка → iPhone подтянет обновление
const version = createHash('sha256').update(out).digest('hex').slice(0, 12);
const swFile = new URL('sw.js', ROOT);
const sw = await readFile(swFile, 'utf8');
await writeFile(swFile, sw.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`));

console.log(`✓ index.html: ${(out.length / 1024).toFixed(0)} КБ (CSS ${(css.length / 1024).toFixed(1)} КБ, иконок ${used.length - missing.length}, Chart.js ${(chartJs.length / 1024).toFixed(0)} КБ), кэш ${version}`);
