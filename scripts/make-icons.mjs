// Рисует иконки приложения и заставку iPhone 14 Pro в PNG (через Playwright/Chromium).
// Запуск: npm run icons
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';

const out = new URL('../icons/', import.meta.url);
await mkdir(out, { recursive: true });

// Знак: гривна на градиенте iOS-синего с сегментом «пончика» бюджета
const glyph = (size, pad = 0) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0A84FF"/><stop offset="1" stop-color="#5E5CE6"/></linearGradient></defs>
  <rect width="100" height="100" fill="url(#g)"/>
  <g transform="translate(${pad} ${pad}) scale(${(100 - 2 * pad) / 100})">
    <circle cx="50" cy="50" r="30" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="9"/>
    <circle cx="50" cy="50" r="30" fill="none" stroke="#34C759" stroke-width="9" stroke-linecap="round"
            stroke-dasharray="${2 * Math.PI * 30 * 0.62} 999" transform="rotate(-90 50 50)"/>
    <text x="50" y="62" text-anchor="middle" font-family="-apple-system, Helvetica, Arial" font-weight="800" font-size="34" fill="#fff">₴</text>
  </g>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(html, w, h, name) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<html><body style="margin:0">${html}</body></html>`);
  await page.screenshot({ path: new URL(name, out).pathname, omitBackground: false });
  console.log('✓', name);
}
await render(glyph(180), 180, 180, 'icon-180.png');
await render(glyph(192), 192, 192, 'icon-192.png');
await render(glyph(512), 512, 512, 'icon-512.png');
await render(glyph(512, 12), 512, 512, 'icon-maskable-512.png'); // запас под маску Android

// Заставка запуска iPhone 14 Pro (1179×2556 = 393×852 @3x)
await page.setViewportSize({ width: 393, height: 852 });
await page.setContent(`<html><body style="margin:0;background:#F2F2F7;height:852px;display:grid;place-items:center;font-family:-apple-system,Helvetica">
  <div style="text-align:center">
    <div style="width:110px;height:110px;border-radius:26px;overflow:hidden;margin:0 auto;box-shadow:0 10px 30px rgba(0,0,0,.15)">${glyph(110)}</div>
    <div style="margin-top:18px;font-size:22px;font-weight:700;color:#000">Бюджет</div>
  </div></body></html>`);
await page.screenshot({ path: new URL('splash-1179x2556.png', out).pathname, scale: 'device' }).catch(() => {});
await browser.close();

// Скриншот выше снят в 1x — переснимаем с плотностью @3x
const b2 = await chromium.launch();
const p2 = await (await b2.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3 })).newPage();
await p2.setContent(`<html><body style="margin:0;background:#F2F2F7;height:852px;display:grid;place-items:center;font-family:-apple-system,Helvetica">
  <div style="text-align:center">
    <div style="width:110px;height:110px;border-radius:26px;overflow:hidden;margin:0 auto;box-shadow:0 10px 30px rgba(0,0,0,.15)">${glyph(110)}</div>
    <div style="margin-top:18px;font-size:22px;font-weight:700;color:#000">Бюджет</div>
  </div></body></html>`);
await p2.screenshot({ path: new URL('splash-1179x2556.png', out).pathname });
await b2.close();
console.log('✓ splash-1179x2556.png');
