// Регресс-тесты калькулятора бюджета.
// Запуск: npm test   (обновить скриншоты-эталоны: npm run test:update)
import { test, expect } from '@playwright/test';

const KEY = 'budget.uah.v1';
const LEGACY_KEY = 'budget.v1';

/** Текст элемента с нормализованными пробелами (Intl использует неразрывные). */
const norm = (s) => s.replace(/[\s  ]+/g, ' ').trim();
const text = (page, sel) => page.locator(sel).innerText().then(norm);

/** Открыть приложение с чистым (или заданным) localStorage. */
async function open(page, storage = null) {
  // Init-скрипт выполняется до кода приложения, но только один раз на вкладку,
  // чтобы последующие page.reload() проверяли реальное сохранение.
  await page.addInitScript(([s]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.clear();
    for (const [k, v] of Object.entries(s || {})) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  }, [storage]);
  await page.goto('/');
  await page.waitForFunction(() => window.BudgetApp);
}

const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
const setRange = (page, id, v) => page.$eval('#' + id, (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
const fillMoney = (page, id, v) => page.locator('#in-' + id).fill(String(v));
async function goTab(page, tab) {
  // Как на iPhone: сначала закрываем клавиатуру («Готово»), иначе таб-бар спрятан
  await page.evaluate(() => document.activeElement?.blur());
  await page.locator(`.tabbar [data-tab="${tab}"]`).click();
}

/* ------------------------------------------------------------------ */
test.describe('Валюта — гривна', () => {
  test('нигде нет рублей, суммы в ₴', async ({ page }) => {
    await open(page);
    const body = await page.locator('body').evaluate(el => el.textContent);
    expect(body).not.toContain('₽');
    expect(body).toContain('₴');
    await expect.poll(() => text(page, '#remainder')).toMatch(/₴$/);
    // У каждого поля ввода суффикс ₴
    await expect(page.locator('.money-box')).toHaveCount(8);
    for (const box of await page.locator('.money-box').all()) await expect(box).toContainText('₴');
  });

  test('формат суммы: разряды и знак гривны', async ({ page }) => {
    await open(page);
    const out = await page.evaluate(() => [1234567, 0, -5000, 99.6].map(window.BudgetApp.money));
    expect(out.map(norm)).toEqual(['1 234 567 ₴', '0 ₴', '-5 000 ₴', '100 ₴']);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Расчёт', () => {
  test('пример по умолчанию считается верно', async ({ page }) => {
    await open(page);
    const c = await page.evaluate(() => window.BudgetApp.calc());
    expect(c).toMatchObject({ income: 43000, expenses: 30700, savings: 4300, reserve: 2150, allocated: 37150, remainder: 5850 });

    await expect.poll(() => text(page, '#remainder')).toBe('5 850 ₴');
    expect(await text(page, '#statIncome')).toBe('43 000 ₴');
    expect(await text(page, '#statExpenses')).toBe('30 700 ₴');
    expect(await text(page, '#statSavings')).toBe('6 450 ₴');
    expect(await text(page, '#statPerPerson')).toBe('15 350 ₴');
    expect(await text(page, '#incomeTotal')).toBe('43 000 ₴');
    expect(await text(page, '#sub-groupMandatory')).toBe('15 500 ₴');
    expect(await text(page, '#sub-groupBasic')).toBe('12 500 ₴');
    expect(await text(page, '#sub-groupPersonal')).toBe('2 700 ₴');
    await expect(page.locator('#statusPill')).toHaveAttribute('data-status', 'surplus');
  });

  test('статусы: нет данных / дефицит / баланс / профицит', async ({ page }) => {
    await open(page);
    const r = await page.evaluate(() => {
      const { calc, getStatus, DEFAULTS } = window.BudgetApp;
      const st = (o) => getStatus(calc({ ...DEFAULTS, ...o })).key;
      return {
        none: st({ salary: 0, freelance: 0 }),
        deficit: st({ rent: 40000 }),
        balanceEdge: st({ salary: 10000, freelance: 0, rent: 0, utilities: 0, food: 8000, transport: 0, health: 0, fun: 0, savingsPct: 0, reserveOn: true, reservePct: 15 }), // остаток 500 = ровно 5%
        surplus: st({}),
        zeroExact: st({ salary: 10000, freelance: 0, rent: 10000, utilities: 0, food: 0, transport: 0, health: 0, fun: 0, savingsPct: 0, reserveOn: false }),
      };
    });
    expect(r).toEqual({ none: 'none', deficit: 'deficit', balanceEdge: 'balance', surplus: 'surplus', zeroExact: 'balance' });
  });

  test('выключенный резерв не учитывается', async ({ page }) => {
    await open(page);
    const c = await page.evaluate(() => window.BudgetApp.calc({ ...window.BudgetApp.DEFAULTS, reserveOn: false }));
    expect(c.reserve).toBe(0);
    expect(c.remainder).toBe(8000);
  });
});

/* ------------------------------------------------------------------ */
test.describe('Ввод и реактивность', () => {
  test('ввод суммы форматируется и сразу пересчитывает итог', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'salary', '50000');
    await expect(page.locator('#in-salary')).toHaveValue('50 000');
    expect(await text(page, '#incomeTotal')).toBe('58 000 ₴');
    await expect.poll(() => text(page, '#remainder')).toBe('18 600 ₴'); // 58000 - 30700 - 5800 - 2900
  });

  test('буквы и лидирующие нули отбрасываются, максимум 9 цифр', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'fun', 'abc0012x3');
    await expect(page.locator('#in-fun')).toHaveValue('123');
    await fillMoney(page, 'fun', '12345678901');
    await expect(page.locator('#in-fun')).toHaveValue('123 456 789');
  });

  test('пустое поле = 0 и показывает подсказку', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'transport', '');
    expect(await page.evaluate(() => window.BudgetApp.state.transport)).toBe(0);
    await expect(page.locator('#share-transport')).toHaveText('Проезд, такси, бензин');
  });

  test('степпер людей ограничен 1…12', async ({ page }) => {
    await open(page);
    await page.locator('#peopleMinus').click();
    await expect(page.locator('#peopleVal')).toHaveText('1');
    await expect(page.locator('#peopleMinus')).toBeDisabled();
    for (let i = 0; i < 15; i++) if (await page.locator('#peoplePlus').isEnabled()) await page.locator('#peoplePlus').click();
    await expect(page.locator('#peopleVal')).toHaveText('12');
    await expect(page.locator('#peoplePlus')).toBeDisabled();
    expect(await text(page, '#statPerPerson')).toBe(norm(await page.evaluate(() => window.BudgetApp.money(30700 / 12))));
  });

  test('слайдер сбережений меняет сумму', async ({ page }) => {
    await open(page);
    await setRange(page, 'savingsPct', 20);
    await expect(page.locator('#savingsPctLabel')).toHaveText('20%');
    expect(await text(page, '#savingsAmount')).toBe('8 600 ₴ в мес.');
  });

  test('переключатель резерва скрывает настройку и выключает резерв', async ({ page }) => {
    await open(page);
    await expect(page.locator('#reserveBox')).toBeVisible();
    await page.locator('#reserveOn').click();
    await expect(page.locator('#reserveBox')).toBeHidden();
    await goTab(page, 'chart');
    expect(await text(page, '#statSavings')).toBe('4 300 ₴');
    await expect(page.locator('[data-tip="no-reserve"]')).toBeVisible();
  });
});

/* ------------------------------------------------------------------ */
test.describe('Индикатор и советы', () => {
  test('дефицит: красный остаток, совет про дефицит первым', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'rent', '40000');
    await goTab(page, 'chart');
    await expect(page.locator('#statusPill')).toHaveAttribute('data-status', 'deficit');
    await expect(page.locator('#statusPill')).toContainText('Дефицит');
    await expect(page.locator('#tips .tip').first()).toHaveAttribute('data-tip', 'deficit');
    await expect(page.locator('[data-tip="rent-high"]')).toBeVisible(); // 40000/43000 > 45%
    await expect(page.locator('#centerLabel')).toHaveText('Не хватает');
  });

  test('всегда 3–4 совета для разных сценариев', async ({ page }) => {
    await open(page);
    const counts = await page.evaluate(() => {
      const { calc, buildTips, DEFAULTS } = window.BudgetApp;
      const cases = [{}, { rent: 40000 }, { fun: 9000, food: 15000 }, { reserveOn: false, savingsPct: 0 },
        { salary: 200000 }, { rent: 0, utilities: 0, food: 0, transport: 0, health: 0, fun: 0 }];
      return cases.map(o => buildTips(calc({ ...DEFAULTS, ...o })).length);
    });
    counts.forEach(n => { expect(n).toBeGreaterThanOrEqual(3); expect(n).toBeLessThanOrEqual(4); });
  });

  test('без дохода — один совет «Укажите доход»', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'salary', '');
    await fillMoney(page, 'freelance', '');
    await expect(page.locator('#tips .tip')).toHaveCount(1);
    await expect(page.locator('#statusPill')).toHaveAttribute('data-status', 'none');
  });

  test('легенда диаграммы скрывает категорию', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    const item = page.locator('#legend [data-key="rent"]');
    await item.click();
    await expect(item).toHaveClass(/off/);
    await item.click();
    await expect(item).not.toHaveClass(/off/);
  });

  test('полоса дохода с легендой', async ({ page }) => {
    await open(page);
    await expect(page.locator('#usageBar > span')).toHaveCount(3);
    const legend = norm(await page.locator('#usageLegend').innerText());
    expect(legend).toContain('Расходы 71%');
    expect(legend).toContain('Свободно 14%');
    expect(legend).toContain('Резерв 5%'); // без лишнего «,0»
  });
});

/* ------------------------------------------------------------------ */
test.describe('Сохранение (localStorage)', () => {
  test('данные сохраняются и восстанавливаются после перезагрузки', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'salary', '41000');
    await page.locator('#peoplePlus').click();
    await setRange(page, 'savingsPct', 15);
    await expect.poll(() => stored(page)).toMatchObject({ salary: 41000, people: 3, savingsPct: 15 });
    await page.reload();
    await expect(page.locator('#in-salary')).toHaveValue('41 000');
    await expect(page.locator('#peopleVal')).toHaveText('3');
    await expect(page.locator('#savingsPct')).toHaveValue('15');
  });

  test('старые нетронутые рублёвые данные заменяются гривневым примером', async ({ page }) => {
    await open(page, { [LEGACY_KEY]: { salary: 120000, freelance: 20000, people: 2, rent: 45000, utilities: 7000, food: 30000, transport: 8000, health: 5000, fun: 6000, savingsPct: 10, reserveOn: true, reservePct: 5, theme: 'dark' } });
    const s = await page.evaluate(() => window.BudgetApp.state);
    expect(s).toMatchObject({ salary: 35000, rent: 12000, theme: 'dark' });
  });

  test('изменённые пользователем старые данные переносятся', async ({ page }) => {
    await open(page, { [LEGACY_KEY]: { salary: 27000, freelance: 0, people: 3, rent: 9000, utilities: 2500, food: 8000, transport: 1000, health: 500, fun: 300, savingsPct: 5, reserveOn: false, reservePct: 5, theme: 'light' } });
    await expect(page.locator('#in-salary')).toHaveValue('27 000');
    await expect(page.locator('#peopleVal')).toHaveText('3');
    await expect(page.locator('#reserveOn')).not.toBeChecked();
  });

  test('битые данные в хранилище не ломают приложение', async ({ page }) => {
    await open(page, { [KEY]: { salary: -500, rent: 'abc', people: 99, savingsPct: 80, reservePct: 0, theme: 'neon' } });
    const s = await page.evaluate(() => window.BudgetApp.state);
    expect(s).toMatchObject({ salary: 0, rent: 0, people: 12, savingsPct: 30, reservePct: 1, theme: 'auto' });
  });

  test('невалидный JSON в хранилище — загружается пример', async ({ page }) => {
    await open(page, { [KEY]: '{not json' });
    await expect(page.locator('#in-salary')).toHaveValue('35 000');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Сброс', () => {
  test('«Очистить все поля» обнуляет значения', async ({ page }) => {
    await open(page);
    await page.locator('#resetBtn').click();
    await expect(page.locator('#sheet')).toHaveClass(/open/);
    await page.locator('#sheetClear').click();
    await expect(page.locator('#sheet')).not.toHaveClass(/open/);
    for (const el of await page.locator('.money-input').all()) await expect(el).toHaveValue('');
    await expect(page.locator('#peopleVal')).toHaveText('1');
    await expect(page.locator('#statusPill')).toHaveAttribute('data-status', 'none');
  });

  test('«Заполнить примером» возвращает пример, «Отмена» ничего не меняет', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'salary', '1');
    await page.locator('#resetBtn').click();
    await page.locator('#sheetCancel').click();
    await expect(page.locator('#in-salary')).toHaveValue('1');
    await page.locator('#resetBtn').click();
    await page.locator('#sheetExample').click();
    await expect(page.locator('#in-salary')).toHaveValue('35 000');
  });
});

/* ------------------------------------------------------------------ */
test.describe('Тема и интерфейс', () => {
  test('переключение темы и сохранение', async ({ page }) => {
    await open(page);
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.locator('#themeSeg [data-mode="dark"]').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect.poll(async () => (await stored(page))?.theme).toBe('dark');
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.locator('#themeBtn').click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
  });

  test('нет горизонтальной прокрутки на iPhone (светлая и тёмная)', async ({ page }) => {
    await open(page);
    for (const mode of ['light', 'dark']) {
      await goTab(page, 'input');
      await page.locator(`#themeSeg [data-mode="${mode}"]`).click();
      for (const tab of ['input', 'chart']) {
        await goTab(page, tab);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${mode} / ${tab}`).toBeLessThanOrEqual(0);
      }
    }
  });

  test('4 пронумерованных шага в правильном порядке', async ({ page }) => {
    await open(page);
    const titles = await page.locator('.step-head .step-title').allInnerTexts();
    expect(titles).toEqual(['Доходы', 'Сколько вас', 'Расходы', 'Сбережения']);
  });

  test('по умолчанию открыта вкладка «Данные», «График» скрыт', async ({ page }) => {
    await open(page);
    await expect(page.locator('#tab-input')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-input')).toBeVisible();
    await expect(page.locator('#panel-chart')).toBeHidden();
    await expect(page.locator('#step1')).toBeVisible();
    await expect(page.locator('#summaryCard')).toBeHidden();
  });

  test('переключение вкладок через таб-бар', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect(page.locator('#tab-chart')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#tab-input')).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('#panel-chart')).toBeVisible();
    await expect(page.locator('#panel-input')).toBeHidden();
    await expect(page.locator('#summaryCard')).toBeVisible();
    await expect(page.locator('#chartCard')).toBeVisible();
    await expect(page.locator('#tips .tip').first()).toBeVisible();
    await expect(page.locator('#navTitle')).toHaveText('График');
    await goTab(page, 'input');
    await expect(page.locator('#panel-input')).toBeVisible();
    await expect(page.locator('#panel-chart')).toBeHidden();
  });

  test('диаграмма имеет размер после перехода на вкладку', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await page.waitForFunction(() => typeof Chart !== 'undefined');
    await expect.poll(() => page.locator('#donut').evaluate(c => c.clientWidth)).toBeGreaterThan(150);
  });

  test('данные с вкладки 1 сразу видны на вкладке 2', async ({ page }) => {
    await open(page);
    await fillMoney(page, 'salary', '50000');
    await goTab(page, 'chart');
    await expect.poll(() => text(page, '#remainder')).toBe('18 600 ₴');
    expect(await text(page, '#statIncome')).toBe('58 000 ₴');
  });

  test('плашка с остатком на вкладке «Данные» открывает график', async ({ page }) => {
    await open(page);
    await expect(page.locator('#floatBar')).toHaveClass(/show/);
    expect(await text(page, '#floatValue')).toBe('5 850 ₴');
    await page.locator('#floatBar').click();
    await expect(page.locator('#panel-chart')).toBeVisible();
    await expect(page.locator('#floatBar')).not.toHaveClass(/show/);
    await page.locator('#editBtn').click();
    await expect(page.locator('#panel-input')).toBeVisible();
  });

  test('выбранная вкладка сохраняется после перезагрузки', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect.poll(async () => (await stored(page))?.tab).toBe('chart');
    await page.reload();
    await expect(page.locator('#panel-chart')).toBeVisible();
    await expect(page.locator('#panel-input')).toBeHidden();
  });

  test('скриншот карточки итога не изменился', async ({ page }) => {
    await open(page);
    await page.waitForLoadState('networkidle');
    await goTab(page, 'chart');
    await expect.poll(() => text(page, '#remainder')).toBe('5 850 ₴');
    await page.waitForTimeout(400); // анимация появления вкладки
    await expect(page.locator('#summaryCard')).toHaveScreenshot('summary-card.png', { animations: 'disabled' });
  });
});

/* ------------------------------------------------------------------ */
/* iPhone 14 Pro: Dynamic Island, индикатор «Домой», альбомная ориентация */
test.describe('iPhone 14 Pro — безопасные зоны', () => {
  // Реальные отступы iPhone 14 Pro (pt). Playwright не эмулирует env(safe-area-inset-*),
  // поэтому подставляем их через CSS-переменные приложения.
  const insetsFor = (project) => project.includes('landscape')
    ? { top: 0, bottom: 21, left: 59, right: 59 }
    : { top: 59, bottom: 34, left: 0, right: 0 };

  async function openWithInsets(page, tab = 'input') {
    await open(page);
    const ins = insetsFor(test.info().project.name);
    await page.evaluate((i) => {
      const r = document.documentElement.style;
      r.setProperty('--sat', i.top + 'px'); r.setProperty('--sab', i.bottom + 'px');
      r.setProperty('--sal', i.left + 'px'); r.setProperty('--sar', i.right + 'px');
    }, ins);
    await goTab(page, tab);
    await page.waitForTimeout(450); // transitions
    const vp = page.viewportSize();
    return { ins, vp };
  }
  const box = (page, sel) => page.locator(sel).boundingBox();

  test('viewport-fit=cover включён (контент под Dynamic Island)', async ({ page }) => {
    await open(page);
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute('content', /viewport-fit=cover/);
    await expect(page.locator('meta[name=apple-mobile-web-app-capable]')).toHaveAttribute('content', 'yes');
  });

  test('навбар и заголовок не заходят под Dynamic Island', async ({ page }) => {
    const { ins } = await openWithInsets(page);
    for (const sel of ['#resetBtn', '#themeBtn']) expect((await box(page, sel)).y).toBeGreaterThanOrEqual(ins.top);
    const h1 = await box(page, '#panel-input h1');
    const nav = await box(page, '#navbar');
    expect(h1.y).toBeGreaterThanOrEqual(nav.y + nav.height - 1);
  });

  test('таб-бар выше индикатора «Домой» и в пределах боковых вырезов', async ({ page }) => {
    const { ins, vp } = await openWithInsets(page);
    for (const sel of ['#tab-input', '#tab-chart']) {
      const b = await box(page, sel);
      expect(b.y + b.height).toBeLessThanOrEqual(vp.height - ins.bottom + 0.5);
      expect(b.x).toBeGreaterThanOrEqual(ins.left - 0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width - ins.right + 0.5);
      expect(b.height).toBeGreaterThanOrEqual(44); // минимальная зона касания по HIG
    }
  });

  test('плашка с остатком не перекрывает таб-бар и вырезы', async ({ page }) => {
    const { ins, vp } = await openWithInsets(page);
    const fb = await box(page, '#floatBar');
    const tb = await box(page, '#tab-input');
    expect(fb.y + fb.height).toBeLessThanOrEqual(tb.y);
    expect(fb.x).toBeGreaterThanOrEqual(ins.left);
    expect(fb.x + fb.width).toBeLessThanOrEqual(vp.width - ins.right);
  });

  test('поля ввода не заходят в боковые вырезы', async ({ page }) => {
    const { ins, vp } = await openWithInsets(page);
    for (const el of await page.locator('.money-box').all()) {
      const b = await el.boundingBox();
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width - ins.right);
    }
    for (const el of await page.locator('#panel-input .icon-sq').all()) {
      const b = await el.boundingBox();
      expect(b.x).toBeGreaterThanOrEqual(ins.left);
    }
  });

  test('последний элемент каждой вкладки докручивается выше нижних панелей', async ({ page }) => {
    for (const [tab, last, cover] of [['input', '#panel-input > p:last-child', '#floatBar'], ['chart', '#editBtn', '#tab-chart']]) {
      await openWithInsets(page, tab);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(200);
      const b = await box(page, last);
      const c = await box(page, cover);
      expect(b.y + b.height, `${tab}: ${last}`).toBeLessThanOrEqual(c.y);
    }
  });

  test('меню сброса выше индикатора «Домой»', async ({ page }) => {
    const { ins, vp } = await openWithInsets(page);
    await page.locator('#resetBtn').click();
    await page.waitForTimeout(400);
    const b = await box(page, '#sheetCancel');
    expect(b.y + b.height).toBeLessThanOrEqual(vp.height - ins.bottom);
    await page.locator('#sheetCancel').click();
  });

  test('шрифт полей ≥ 16px — iOS не зумит страницу при фокусе', async ({ page }) => {
    await open(page);
    const sizes = await page.$$eval('.money-input', els => els.map(e => parseFloat(getComputedStyle(e).fontSize)));
    sizes.forEach(s => expect(s).toBeGreaterThanOrEqual(16));
  });

  test('при вводе (клавиатура) нижние панели прячутся', async ({ page }) => {
    await open(page);
    await page.locator('#in-rent').focus();
    await expect(page.locator('body')).toHaveClass(/kb/);
    await expect(page.locator('.tabbar')).toHaveCSS('opacity', '0');
    await page.locator('#in-rent').blur();
    await expect(page.locator('body')).not.toHaveClass(/kb/);
    await expect(page.locator('.tabbar')).toHaveCSS('opacity', '1');
  });

  test('карточки помещаются по ширине на обеих вкладках', async ({ page }) => {
    for (const tab of ['input', 'chart']) {
      const { vp, ins } = await openWithInsets(page, tab);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      const wide = await page.$$eval(`#panel-${tab} section`, (els, w) => els.filter(e => {
        const r = e.getBoundingClientRect(); return r.width > 0 && (r.left < 0 || r.right > w);
      }).length, vp.width);
      expect(wide).toBe(0);
    }
  });
});
