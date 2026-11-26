// Регресс-тесты калькулятора бюджета.
// Запуск: npm test   (обновить скриншоты-эталоны: npm run test:update)
import { test, expect } from '@playwright/test';

const KEY = 'budget.uah.v1';
const LEGACY_KEY = 'budget.v1';

/** Текст элемента с нормализованными пробелами (Intl использует неразрывные). */
const norm = (s) => s.replace(/[\s  ]+/g, ' ').trim();
const text = (page, sel) => page.locator(sel).innerText().then(norm);

// Курс НБУ в тестах фиксированный (настоящий API не вызывается)
const NBU = { USD: 41.5, EUR: 45 };

/**
 * Весь внешний интернет в тестах отключён: приложение обязано работать без CDN.
 * Запросы к API НБУ подменяются фиксированным курсом (или тоже обрываются, nbu: false).
 */
async function blockInternet(page, { nbu = true } = {}) {
  await page.route(/^https?:\/\/(?!localhost[:/])/, (route) => {
    const u = new URL(route.request().url());
    if (nbu && u.hostname === 'bank.gov.ua') {
      const code = u.searchParams.get('valcode');
      return route.fulfill({ json: [{ r030: 0, txt: code, rate: NBU[code], cc: code, exchangedate: '26.11.2026' }] });
    }
    return route.abort();
  });
}

/** Открыть приложение с чистым (или заданным) localStorage. */
async function open(page, storage = null, { nbu = true } = {}) {
  await blockInternet(page, { nbu });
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
    await expect(page.locator('.money-box')).toHaveCount(10); // 2 дохода + 6 категорий + 2 поля цели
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
      for (const tab of ['input', 'spend', 'chart']) {
        await goTab(page, tab);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${mode} / ${tab}`).toBeLessThanOrEqual(0);
      }
    }
  });

  test('4 пронумерованных шага в правильном порядке', async ({ page }) => {
    await open(page);
    const titles = await page.locator('.step-head .step-title').allInnerTexts();
    expect(titles).toEqual(['Доходы', 'Сколько вас', 'Расходы', 'Сбережения', 'Настройки']);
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
    for (const tab of ['input', 'spend', 'chart']) {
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

/* ================================================================== */
/* 1–2. Без интернета, иконка, манифест                                 */
test.describe('Работа без интернета и установка на «Домой»', () => {
  test('стили, иконки и диаграммы встроены — внешних запросов нет', async ({ page }) => {
    const external = [];
    page.on('request', (r) => { const h = new URL(r.url()).hostname; if (h !== 'localhost' && h !== 'bank.gov.ua') external.push(r.url()); });
    await open(page);
    expect(external).toEqual([]);
    // Tailwind применился
    const radius = await page.locator('#summaryCard').evaluate(el => getComputedStyle(el).borderTopLeftRadius);
    expect(radius).toBe('24px');
    // Иконки — SVG-маски
    const mask = await page.locator('.icon-sq .fa-house').first().evaluate(el => {
      const s = getComputedStyle(el); return s.webkitMaskImage || s.maskImage;
    });
    expect(mask).toContain('data:image/svg+xml');
    // Chart.js встроен
    expect(await page.evaluate(() => typeof Chart)).toBe('function');
  });

  test('в index.html нет ссылок на CDN', async ({ request }) => {
    const html = await (await request.get('/')).text();
    expect(html).not.toMatch(/cdn\.tailwindcss|cdnjs|jsdelivr|unpkg/);
  });

  test('манифест, иконки и заставка на месте', async ({ page, request }) => {
    await open(page);
    await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute('href', 'icons/icon-180.png');
    await expect(page.locator('link[rel=manifest]')).toHaveAttribute('href', 'manifest.webmanifest');
    const manifest = await (await request.get('/manifest.webmanifest')).json();
    expect(manifest).toMatchObject({ short_name: 'Бюджет', display: 'standalone', start_url: './' });
    const files = ['icons/icon-180.png', 'icons/splash-1179x2556.png', ...manifest.icons.map(i => i.src)];
    for (const f of files) {
      const r = await request.get('/' + f);
      expect(r.status(), f).toBe(200);
      expect(r.headers()['content-type']).toBe('image/png');
    }
  });

  test.describe('Service Worker', () => {
    test.use({ serviceWorkers: 'allow' });
    test('после первого открытия приложение грузится офлайн', async ({ page, context }) => {
      test.skip(!test.info().project.name.includes('chromium'), 'Service Worker проверяем в Chromium');
      await open(page);
      await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 15_000 });
      await context.setOffline(true);
      await page.reload();
      await page.waitForFunction(() => window.BudgetApp);
      await expect(page.locator('#panel-input h1')).toHaveText('Данные');
      await context.setOffline(false);
    });
  });
});

/* ================================================================== */
/* 4. План и факт                                                       */
async function addTx(page, { amount, cat, note = '' }) {
  await goTab(page, 'spend');
  await page.locator('#addTxBtn').click();
  await expect(page.locator('#fsheet')).toHaveClass(/open/);
  await page.locator('#txAmount').fill(String(amount));
  if (cat) await page.locator(`#txCats [data-cat="${cat}"]`).click();
  if (note) await page.locator('#txNote').fill(note);
  await page.locator('#fsheetSave').click();
}

test.describe('Траты: план и факт', () => {
  test('добавление траты с калькулятором чеков', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    await page.locator('#addTxBtn').click();
    await page.locator('#txAmount').fill('350+120+89');
    await expect.poll(() => text(page, '#txPreview')).toBe('= 559 ₴');
    await page.locator('#txCats [data-cat="food"]').click();
    await page.locator('#txNote').fill('Сильпо');
    await page.locator('#fsheetSave').click();
    await expect(page.locator('#fsheet')).not.toHaveClass(/open/);
    expect(await text(page, '#spentTotal')).toBe('559 ₴');
    expect(await text(page, '#spentPlan')).toBe('из 30 700 ₴ по плану');
    expect(await text(page, '[data-progress="food"]')).toContain('559 ₴ из 10 000 ₴');
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
    await expect(page.locator('#txList')).toContainText('Сильпо');
    // Сохраняется
    await expect.poll(async () => (await stored(page))?.tx?.length).toBe(1);
    await page.reload();
    await goTab(page, 'spend');
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
  });

  test('перерасход по категории подсвечивается красным', async ({ page }) => {
    await open(page);
    await addTx(page, { amount: 12000, cat: 'food' });
    const row = page.locator('[data-progress="food"]');
    expect(norm(await row.innerText())).toContain('12 000 ₴ из 10 000 ₴');
    const color = await row.locator('.bar span').evaluate(el => el.style.background);
    expect(color).toContain('--red');
  });

  test('общий перерасход — сообщение', async ({ page }) => {
    await open(page);
    await addTx(page, { amount: 40000, cat: 'rent' });
    await expect(page.locator('#spentInfo')).toContainText('Перерасход');
  });

  test('пустая сумма не сохраняется', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    await page.locator('#addTxBtn').click();
    await page.locator('#fsheetSave').click();
    await expect(page.locator('#fsheet')).toHaveClass(/open/);
    await expect(page.locator('#txAmount')).toHaveAttribute('aria-invalid', 'true');
    await page.locator('#fsheetCancel').click();
    await expect(page.locator('#fsheet')).not.toHaveClass(/open/);
    expect((await page.evaluate(() => window.BudgetApp.state)).tx).toHaveLength(0);
  });

  test('удаление траты', async ({ page }) => {
    await open(page);
    await addTx(page, { amount: 500, cat: 'fun' });
    await page.locator('#txList [data-tx]').click();
    await page.locator('#confirmDelTx').click();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(0);
    await expect(page.locator('#txList')).toContainText('Пока нет трат');
  });

  test('переключение месяцев: прошлый месяц и запрет будущего', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    await expect(page.locator('#monthNext')).toBeDisabled();
    const cur = await text(page, '#spendMonth');
    await page.locator('#monthPrev').click();
    expect(await text(page, '#spendMonth')).not.toBe(cur);
    await expect(page.locator('#spentInfo')).toContainText('трат не записано');
    await page.locator('#monthNext').click();
    expect(await text(page, '#spendMonth')).toBe(cur);
  });
});

/* ================================================================== */
/* 5. История по месяцам                                                */
test.describe('История по месяцам', () => {
  test('план прошлого месяца берётся из истории, график показывает месяцы', async ({ page }) => {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const pk = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
    await open(page, { [KEY]: {
      history: { [pk]: { income: 40000, expenses: 20000, savings: 4000, reserve: 0,
        cats: [{ id: 'food', label: 'Продукты', icon: 'fa-basket-shopping', color: 'green', group: 'groupBasic', amount: 20000 }] } },
      tx: [{ id: 'a1', cat: 'food', amount: 21000, note: '', date: `${pk}-15` }],
    } });
    await goTab(page, 'spend');
    await page.locator('#monthPrev').click();
    expect(await text(page, '#spentPlan')).toBe('из 20 000 ₴ по плану');
    await expect(page.locator('#spentInfo')).toContainText('перерасходом 1 000 ₴'.replace(' ', ' '));
    await goTab(page, 'chart');
    const label = norm(await page.locator('#historyChart').getAttribute('aria-label'));
    expect(label).toContain('план 20 000 ₴, потрачено 21 000 ₴');
    expect(label).toContain('план 30 700 ₴, потрачено 0 ₴');
  });

  test('текущий месяц автоматически сохраняется в историю', async ({ page }) => {
    await open(page);
    await expect.poll(async () => Object.keys((await stored(page))?.history || {}).length).toBe(1);
    const h = Object.values((await stored(page)).history)[0];
    expect(h).toMatchObject({ income: 43000, expenses: 30700 });
  });
});

/* ================================================================== */
/* 6. Свои категории                                                    */
test.describe('Свои категории', () => {
  test('добавить категорию и указать сумму', async ({ page }) => {
    await open(page);
    await page.locator('#addCatBtn').click();
    await page.locator('#catName').fill('Кредит');
    await page.locator('#catGroupSeg [data-group="groupMandatory"]').click();
    await page.locator('#catIcons [data-icon="fa-credit-card"]').click();
    await page.locator('#fsheetSave').click();
    const row = page.locator('#groupMandatory .row', { hasText: 'Кредит' });
    await expect(row).toBeVisible();
    await row.locator('.money-input').fill('2000');
    await page.evaluate(() => document.activeElement.blur());
    expect(await page.evaluate(() => window.BudgetApp.calc().expenses)).toBe(32700);
    // Категория доступна при записи траты
    await goTab(page, 'spend');
    await page.locator('#addTxBtn').click();
    await expect(page.locator('#txCats')).toContainText('Кредит');
  });

  test('режим «Изменить» не сбрасывает подытоги и доли', async ({ page }) => {
    await open(page);
    await page.locator('#catEditBtn').click();
    expect(await text(page, '#sub-groupMandatory')).toBe('15 500 ₴');
    await expect(page.locator('#share-rent')).toHaveText('28% дохода');
    await page.locator('#catEditBtn').click();
    expect(await text(page, '#sub-groupBasic')).toBe('12 500 ₴');
  });

  test('название месяца не наезжает на стрелки', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    const [l, m, r] = await Promise.all(['#monthPrev', '#spendMonth', '#monthNext'].map(s => page.locator(s).boundingBox()));
    expect(l.x + l.width).toBeLessThanOrEqual(m.x + 0.5);
    expect(m.x + m.width).toBeLessThanOrEqual(r.x + 0.5);
  });

  test('удалить категорию', async ({ page }) => {
    await open(page);
    await page.locator('#catEditBtn').click();
    await page.locator('[data-del="rent"]').click();
    await page.locator('#confirmDelCat').click();
    await expect(page.locator('#in-rent')).toHaveCount(0);
    expect(await page.evaluate(() => window.BudgetApp.calc().expenses)).toBe(18700);
    await page.reload();
    await expect(page.locator('#in-rent')).toHaveCount(0);
  });

  test('переименовать категорию', async ({ page }) => {
    await open(page);
    await page.locator('#catEditBtn').click();
    await page.locator('[data-rename="rent"]').fill('Квартира');
    await page.locator('[data-rename="rent"]').press('Tab');
    await page.locator('#catEditBtn').click();
    await expect(page.locator('#groupMandatory')).toContainText('Квартира');
    await goTab(page, 'chart');
    await expect(page.locator('#legend [data-key="rent"]')).toContainText('Квартира');
  });

  test('советы работают, даже если стандартные категории удалены', async ({ page }) => {
    await open(page);
    const n = await page.evaluate(() => {
      const { sanitize, calc, buildTips } = window.BudgetApp;
      return [sanitize({ categories: [] }), sanitize({ categories: [{ id: 'cx', label: 'Кредит', group: 'groupMandatory' }], cx: 90000 })]
        .map(s => buildTips(calc(s)).length);
    });
    n.forEach(x => { expect(x).toBeGreaterThanOrEqual(3); expect(x).toBeLessThanOrEqual(4); });
  });

  test('название категории не выполняется как HTML', async ({ page }) => {
    await open(page, { [KEY]: { categories: [{ id: 'evil', label: '<img src=x onerror="window.__xss=1">', icon: 'fa-tag', color: 'red', group: 'groupBasic' }], evil: 100 } });
    await goTab(page, 'chart');
    await goTab(page, 'spend');
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    await expect(page.locator('#groupBasic')).toContainText('<img src=x');
  });
});

/* ================================================================== */
/* 7. Цель накоплений                                                   */
test.describe('Цель накоплений', () => {
  test('срок до цели и карточка на графике', async ({ page }) => {
    await open(page);
    await page.locator('#goalName').fill('Ноутбук');
    await fillMoney(page, 'goalAmount', '43000');
    await page.evaluate(() => document.activeElement.blur());
    await expect(page.locator('#goalEta')).toContainText('10 месяцев'); // 43 000 / 4 300
    await goTab(page, 'chart');
    await expect(page.locator('#goalCard')).toBeVisible();
    await expect(page.locator('#goalTitle')).toHaveText('Ноутбук');
    await goTab(page, 'input');
    await fillMoney(page, 'goalSaved', '21500');
    await expect(page.locator('#goalEta')).toContainText('5 месяцев');
    await fillMoney(page, 'goalSaved', '50000');
    await expect(page.locator('#goalEta')).toContainText('Цель достигнута');
  });

  test('без сбережений — подсказка включить их', async ({ page }) => {
    await open(page);
    await setRange(page, 'savingsPct', 0);
    await fillMoney(page, 'goalAmount', '10000');
    await expect(page.locator('#goalEta')).toContainText('Включите сбережения');
  });

  test('без цели карточка скрыта', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect(page.locator('#goalCard')).toBeHidden();
  });
});

/* ================================================================== */
/* 8. Курс НБУ                                                          */
test.describe('Валюта: курс НБУ', () => {
  test('доллары: курс загружается и показывается рядом с гривнами', async ({ page }) => {
    await open(page);
    await page.locator('#fxSeg [data-fx="USD"]').click();
    await expect(page.locator('#fxInfo')).toContainText('1 $ = 41,50 ₴');
    await goTab(page, 'chart');
    await expect(page.locator('#fxRemainder')).toHaveText('≈ $141'); // 5850 / 41.5
  });

  test('без интернета используется сохранённый курс', async ({ page }) => {
    await open(page, { [KEY]: { fx: 'EUR' }, 'budget.fx': { USD: { rate: 40, date: '01.11.2026' }, EUR: { rate: 50, date: '01.11.2026' }, fetchedOn: '2000-01-01' } }, { nbu: false });
    await expect(page.locator('#fxInfo')).toContainText('01.11.2026');
    await goTab(page, 'chart');
    await expect(page.locator('#fxRemainder')).toHaveText('≈ €117'); // 5850 / 50
  });

  test('«Только ₴» — без пересчёта', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect(page.locator('#fxRemainder')).toHaveText('');
  });
});

/* ================================================================== */
/* 9. Калькулятор в поле                                                */
test.describe('Калькулятор в поле суммы', () => {
  test('разбор выражений', async ({ page }) => {
    await open(page);
    const r = await page.evaluate(() => ['1200+350+800', '350*4', '1000/3', '5-10', '1 200+350', '12++3', '7/0', '100+'].map(window.BudgetApp.evalExpr));
    expect(r).toEqual([2350, 1400, 333, 0, 1550, null, null, 100]);
  });

  test('выражение в поле плана: подсказка и итог после ввода', async ({ page }) => {
    await open(page);
    await page.locator('#in-food').fill('1200+350');
    await expect(page.locator('#share-food')).toHaveText(/= 1\s550\s₴/);
    expect(await page.evaluate(() => window.BudgetApp.state.food)).toBe(1550);
    await page.locator('#in-food').blur();
    await expect(page.locator('#in-food')).toHaveValue('1 550');
  });

  test('поля сумм открывают клавиатуру с + и *', async ({ page }) => {
    await open(page);
    const modes = await page.$$eval('.money-input', els => [...new Set(els.map(e => e.inputMode))]);
    expect(modes).toEqual(['tel']);
  });
});

/* ================================================================== */
/* 10. Свайп между вкладками                                            */
test.describe('Свайп между вкладками', () => {
  test('свайп влево/вправо переключает вкладки', async ({ page }) => {
    test.skip(!test.info().project.name.includes('chromium'), 'Сенсорные жесты эмулируем через Chromium DevTools');
    await open(page);
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (x1, x2, y = 300) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x1, y }] });
      for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x1 + (x2 - x1) * i / 5, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(330, 60);
    await expect(page.locator('#panel-spend')).toBeVisible();
    await swipe(330, 60);
    await expect(page.locator('#panel-chart')).toBeVisible();
    await swipe(330, 60); // дальше некуда
    await expect(page.locator('#panel-chart')).toBeVisible();
    await swipe(60, 330);
    await expect(page.locator('#panel-spend')).toBeVisible();
  });
});

/* ================================================================== */
/* 11. Экспорт, импорт, «Поделиться»                                    */
test.describe('Резервная копия и «Поделиться»', () => {
  const noShare = (page) => page.addInitScript(() => { Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }); });

  test('экспорт в файл и восстановление из него (даже если поле в фокусе)', async ({ page }) => {
    await noShare(page);
    await open(page);
    await addTx(page, { amount: 777, cat: 'food' });
    await goTab(page, 'input');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportBtn').click()]);
    expect(download.suggestedFilename()).toMatch(/^budget-\d{4}-\d{2}-\d{2}\.json$/);
    const path = await download.path();
    const json = JSON.parse(await (await import('node:fs/promises')).readFile(path, 'utf8'));
    expect(json).toMatchObject({ app: 'budget-uah', version: 2 });
    expect(json.data.tx).toHaveLength(1);

    // Портим данные и восстанавливаем
    await fillMoney(page, 'salary', '1');
    await page.locator('#importFile').setInputFiles(path);
    await page.locator('#confirmImport').click();
    await expect(page.locator('#in-salary')).toHaveValue('35 000');
    expect((await page.evaluate(() => window.BudgetApp.state)).tx).toHaveLength(1);
  });

  test('чужой файл не импортируется', async ({ page }) => {
    await open(page);
    await page.locator('#importFile').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"hello":1}') });
    await expect(page.locator('#toast')).toContainText('не файл резервной копии');
    await expect(page.locator('#sheet')).not.toHaveClass(/open/);
  });

  test('импорт отбрасывает некорректные записи', async ({ page }) => {
    await open(page);
    const r = await page.evaluate(() => window.BudgetApp.sanitize({
      tx: [{ cat: 'food', amount: 100, date: '2026-11-01' }, { cat: 'food', amount: -5, date: '2026-11-01' },
           { cat: '__proto__', amount: 10, date: '2026-11-01' }, { cat: 'food', amount: 10, date: 'вчера' }, null],
      goal: { name: 'x'.repeat(100), amount: 'abc' },
    }));
    expect(r.tx).toHaveLength(1);
    expect(r.goal.name).toHaveLength(40);
    expect(r.goal.amount).toBe(0);
  });

  test('«Поделиться итогом» — картинка PNG через меню iOS', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.canShare = () => true;
      navigator.share = async (d) => { window.__shared = { name: d.files[0].name, type: d.files[0].type, size: d.files[0].size }; };
    });
    await open(page);
    await goTab(page, 'chart');
    await page.locator('#shareBtn').click();
    await expect.poll(() => page.evaluate(() => window.__shared)).toMatchObject({ type: 'image/png', name: expect.stringMatching(/^budget-\d{4}-\d{2}\.png$/) });
    expect((await page.evaluate(() => window.__shared)).size).toBeGreaterThan(10_000);
  });
});

/* ================================================================== */
/* 12. Доступность                                                      */
test.describe('Доступность', () => {
  test('крупный текст iOS (Dynamic Type): шрифт растёт, вёрстка не ломается', async ({ page }) => {
    await open(page);
    // Эмулируем «Настройки → Экран → Размер текста» ×1.3 (на iPhone это значение даёт шрифт -apple-system-body)
    await page.evaluate(() => document.documentElement.style.setProperty('--fs', '1.3'));
    await expect.poll(() => page.locator('#step1 .step-title').evaluate(el => getComputedStyle(el).fontSize)).toBe('26px');
    expect(await page.locator('.money-input').first().evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(22.1, 0);
    for (const tab of ['input', 'spend', 'chart']) {
      await goTab(page, tab);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), tab).toBeLessThanOrEqual(0);
    }
  });

  test('«Уменьшение движения»: анимации выключены', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    expect(await page.locator('#panel-input').evaluate(el => getComputedStyle(el).animationDuration)).toBe('0s');
    await fillMoney(page, 'salary', '50000');
    expect(await text(page, '#remainder')).toBe('18 600 ₴'); // без анимации — сразу
  });

  test('у всех кнопок есть понятное имя для VoiceOver', async ({ page }) => {
    await open(page);
    for (const tab of ['input', 'spend', 'chart']) {
      await goTab(page, tab);
      const unnamed = await page.$$eval('button', bs => bs.filter(b => b.offsetParent !== null || getComputedStyle(b).position === 'fixed')
        .filter(b => !(b.getAttribute('aria-label') || b.textContent).trim()).map(b => b.outerHTML.slice(0, 80)));
      expect(unnamed, tab).toEqual([]);
    }
  });

  test('диаграммы описаны текстом, легенда сообщает состояние', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect(page.locator('#donut')).toHaveAttribute('role', 'img');
    expect(norm(await page.locator('#donut').getAttribute('aria-label'))).toContain('Аренда 12 000 ₴');
    const item = page.locator('#legend [data-key="rent"]');
    await expect(item).toHaveAttribute('aria-pressed', 'true');
    await item.click();
    await expect(item).toHaveAttribute('aria-pressed', 'false');
  });

  test('вкладки размечены как tablist', async ({ page }) => {
    await open(page);
    await expect(page.locator('[role=tablist] [role=tab]')).toHaveCount(3);
    await goTab(page, 'spend');
    await expect(page.locator('#tab-spend')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#panel-spend')).toHaveAttribute('role', 'tabpanel');
  });
});
