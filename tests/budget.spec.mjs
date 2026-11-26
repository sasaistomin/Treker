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
    await expect(page.locator('.money-box')).toHaveCount(8); // 2 дохода + 6 категорий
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
  if (cat) await page.locator(`#txCats [data-chip="${cat}"]`).click();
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
    await page.locator('#txCats [data-chip="food"]').click();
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

  test('удаление операции и отмена удаления', async ({ page }) => {
    await open(page);
    await addTx(page, { amount: 500, cat: 'fun' });
    await page.locator('#txList [data-tx]').click();
    await page.locator('#txDelete').click();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(0);
    await expect(page.locator('#txList')).toContainText('Пока нет операций');
    await page.locator('#toastAction').click(); // «Отменить»
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
  });

  test('редактирование операции: сумма, категория, комментарий', async ({ page }) => {
    await open(page);
    await addTx(page, { amount: 500, cat: 'fun', note: 'Кино' });
    await page.locator('#txList [data-tx]').click();
    await expect(page.locator('#fsheetTitle')).toHaveText('Изменить операцию');
    await expect(page.locator('#txAmount')).toHaveValue('500');
    await expect(page.locator('#txNote')).toHaveValue('Кино');
    await page.locator('#txAmount').fill('650');
    await page.locator('#txCats [data-chip="food"]').click();
    await page.locator('#txNote').fill('Кино и попкорн');
    await page.locator('#fsheetSave').click();
    const tx = (await page.evaluate(() => window.BudgetApp.state)).tx;
    expect(tx).toHaveLength(1);
    expect(tx[0]).toMatchObject({ amount: 650, cat: 'food', note: 'Кино и попкорн' });
    expect(await text(page, '[data-progress="food"]')).toContain('650 ₴ из 10 000 ₴');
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
/* 7 / 10. Цели накоплений (несколько, с долями)                        */
async function addGoal(page, { name, amount, saved }) {
  const n = await page.locator('#goalsList [data-goal]').count();
  await page.locator('#addGoalBtn').click();
  const g = page.locator('#goalsList [data-goal]').nth(n); // фиксированный индекс, а не «последняя»
  await g.locator('[data-gname]').fill(name);
  await g.locator('input[id^="gamt-"]').fill(String(amount));
  if (saved) await g.locator('input[id^="gsav-"]').fill(String(saved));
  await page.evaluate(() => document.activeElement.blur());
  return g;
}

test.describe('Цели накоплений', () => {
  test('одна цель: срок и карточка на графике', async ({ page }) => {
    await open(page);
    const g = await addGoal(page, { name: 'Ноутбук', amount: 43000 });
    await expect(g.locator('[id^="geta-"]')).toContainText('10 месяцев'); // 43 000 / 4 300
    await expect(page.locator('#goalsNote')).toContainText('100%');
    await goTab(page, 'chart');
    await expect(page.locator('[data-goal-card]')).toHaveCount(1);
    await expect(page.locator('[data-goal-card]')).toContainText('Ноутбук');
    await goTab(page, 'input');
    await g.locator('input[id^="gsav-"]').fill('50000');
    await expect(g.locator('[id^="geta-"]')).toContainText('Цель достигнута');
  });

  test('две цели делят сбережения по долям', async ({ page }) => {
    await open(page);
    const a = await addGoal(page, { name: 'Отпуск', amount: 21500 });
    // Вторая цель получает свободный остаток доли (0%) — делим 50 / 50
    const b = await addGoal(page, { name: 'Подушка', amount: 43000 });
    for (let i = 0; i < 5; i++) await a.locator('[data-gshare][data-d="-10"]').click();
    for (let i = 0; i < 5; i++) await b.locator('[data-gshare][data-d="10"]').click();
    await expect(a.locator('[id^="gshare-"]')).toHaveText('50%');
    await expect(b.locator('[id^="gshare-"]')).toHaveText('50%');
    await expect(a.locator('[id^="geta-"]')).toContainText('10 месяцев'); // 21 500 / 2 150
    await expect(b.locator('[id^="geta-"]')).toContainText('20 месяцев'); // 43 000 / 2 150
    await expect(page.locator('#goalsNote')).toContainText('100%');
    // Перебор долей
    await b.locator('[data-gshare][data-d="10"]').click();
    await expect(page.locator('#goalsNote')).toContainText('больше 100%');
    await goTab(page, 'chart');
    await expect(page.locator('[data-goal-card]')).toHaveCount(2);
  });

  test('удаление цели с отменой', async ({ page }) => {
    await open(page);
    const g = await addGoal(page, { name: 'Велосипед', amount: 10000 });
    await g.locator('[data-gdel]').click();
    await expect(page.locator('#goalsList [data-goal]')).toHaveCount(0);
    await page.locator('#toastAction').click();
    await expect(page.locator('#goalsList [data-goal]')).toHaveCount(1);
    await expect(page.locator('[data-gname]')).toHaveValue('Велосипед');
  });

  test('без сбережений — подсказка включить их', async ({ page }) => {
    await open(page);
    await setRange(page, 'savingsPct', 0);
    const g = await addGoal(page, { name: 'X', amount: 10000 });
    await expect(g.locator('[id^="geta-"]')).toContainText('Включите сбережения');
  });

  test('цель из прошлой версии переносится', async ({ page }) => {
    await open(page, { [KEY]: { goal: { name: 'Ноутбук', amount: 60000, saved: 12000 } } });
    const s = await page.evaluate(() => window.BudgetApp.state);
    expect(s.goals).toEqual([expect.objectContaining({ name: 'Ноутбук', amount: 60000, saved: 12000, share: 100 })]);
    await expect(page.locator('[data-gname]')).toHaveValue('Ноутбук');
  });

  test('без целей карточек на графике нет', async ({ page }) => {
    await open(page);
    await goTab(page, 'chart');
    await expect(page.locator('[data-goal-card]')).toHaveCount(0);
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
    expect(json).toMatchObject({ app: 'budget-uah', version: 3 });
    expect(json.data.lock).toBeNull(); // ключ Face ID не попадает в копию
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
    expect(r.goals[0].name).toHaveLength(40);
    expect(r.goals[0].amount).toBe(0);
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

/* ================================================================== */
/* Фиксированная дата для тестов, зависящих от календаря               */
const FIXED_NOW = new Date('2026-11-15T12:00:00');
const fixClock = (page) => page.clock.setFixedTime(FIXED_NOW);

/* 3. Обновление приложения                                             */
test.describe('Новая версия приложения', () => {
  test.use({ serviceWorkers: 'allow' });
  test('плашка «Доступна новая версия» и обновление по кнопке', async ({ page, request }) => {
    test.skip(!test.info().project.name.includes('chromium'), 'Service Worker проверяем в Chromium');
    await open(page);
    await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 15_000 });
    await expect(page.locator('#updateBar')).not.toHaveClass(/show/);
    await request.post('/__test/bump-sw'); // сервер начинает отдавать «новую» версию sw.js
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    await expect(page.locator('#updateBar')).toHaveClass(/show/, { timeout: 15_000 });
    await Promise.all([page.waitForEvent('load'), page.locator('#updateBtn').click()]);
    await page.waitForFunction(() => window.BudgetApp);
    await expect(page.locator('#updateBar')).not.toHaveClass(/show/);
  });
});

/* 5. Украинский язык                                                   */
test.describe('Українська мова', () => {
  const RUSSIAN_ONLY = /[ыэёъЫЭЁЪ]/;

  test('переключение на украинский: весь интерфейс переведён', async ({ page }) => {
    await open(page);
    await page.locator('#langSeg [data-lang="uk"]').click();
    await expect(page.locator('#panel-input h1')).toHaveText('Дані');
    await expect(page.locator('#tab-spend')).toContainText('Витрати');
    await expect(page.locator('html')).toHaveAttribute('lang', 'uk');
    // Пройти по всем вкладкам и формам, затем проверить, что не осталось русского текста
    const collect = () => page.evaluate(() => document.body.innerText);
    const texts = [await collect()];
    await addTx(page, { amount: 300, cat: 'food', note: 'АТБ' });
    texts.push(await collect());
    await page.locator('#addIncomeBtn').click(); texts.push(await collect()); await page.locator('#fsheetCancel').click();
    await page.locator('#addRecBtn').click(); texts.push(await collect()); await page.locator('#fsheetCancel').click();
    await goTab(page, 'chart'); texts.push(await collect());
    await goTab(page, 'input');
    await page.locator('#addCatBtn').click(); texts.push(await collect()); await page.locator('#fsheetCancel').click();
    await page.locator('#resetBtn').click(); texts.push(await collect()); await page.locator('#sheetCancel').click();
    await addGoal(page, { name: 'Ноутбук', amount: 43000 }); texts.push(await collect());
    for (const s of texts) {
      const bad = s.split('\n').filter(l => RUSSIAN_ONLY.test(l) && !l.includes('Русский'));
      expect(bad).toEqual([]);
    }
    expect(await page.evaluate(() => window.BudgetApp.i18nMissing)).toEqual([]);
    expect(await text(page, '#peopleHint')).toBe('2 людини у бюджеті');
    expect(await text(page, '.month-label >> nth=0')).toMatch(/листопад|грудень|січень|лютий|березень|квітень|травень|червень|липень|серпень|вересень|жовтень/i);
  });

  test('язык сохраняется, обратно на русский', async ({ page }) => {
    await open(page);
    await page.locator('#langSeg [data-lang="uk"]').click();
    await expect.poll(async () => (await stored(page))?.lang).toBe('uk');
    await page.reload();
    await expect(page.locator('#panel-input h1')).toHaveText('Дані');
    await page.locator('#langSeg [data-lang="ru"]').click();
    await expect(page.locator('#panel-input h1')).toHaveText('Данные');
    await expect(page.locator('#txSearch')).toHaveAttribute('placeholder', 'Поиск: магазин, комментарий, сумма');
    expect(await text(page, '#peopleHint')).toBe('2 человека в бюджете');
  });

  test.describe('iPhone на украинском', () => {
    test.use({ locale: 'uk-UA' });
    test('язык по умолчанию — украинский', async ({ page }) => {
      await open(page);
      await expect(page.locator('#panel-input h1')).toHaveText('Дані');
    });
  });
});

/* 6. Регулярные платежи                                                */
async function addRec(page, { name, amount, cat, day, now = true }) {
  await goTab(page, 'spend');
  await page.locator('#addRecBtn').click();
  await page.locator('#recName').fill(name);
  await page.locator('#recAmount').fill(String(amount));
  if (cat) await page.locator(`#recCats [data-chip="${cat}"]`).click();
  const cur = Number(await page.locator('#recDayVal').innerText());
  for (let i = 0; i < Math.abs(day - cur); i++) await page.locator(day > cur ? '#recDayPlus' : '#recDayMinus').click();
  if (!now) await page.locator('#recNow').uncheck();
  await page.locator('#fsheetSave').click();
}

test.describe('Регулярные платежи', () => {
  test('день уже наступил — платёж сразу записан, без дублей после перезагрузки', async ({ page }) => {
    await fixClock(page);
    await open(page);
    await addRec(page, { name: 'Netflix', amount: 249, cat: 'fun', day: 5 });
    await expect(page.locator('#recList [data-rec]')).toContainText('записан в этом месяце');
    let s = await page.evaluate(() => window.BudgetApp.state);
    expect(s.tx).toEqual([expect.objectContaining({ amount: 249, cat: 'fun', note: 'Netflix', date: '2026-11-05' })]);
    await page.reload();
    s = await page.evaluate(() => window.BudgetApp.state);
    expect(s.tx).toHaveLength(1);
  });

  test('день ещё не наступил — запишется позже', async ({ page }) => {
    await fixClock(page);
    await open(page);
    await addRec(page, { name: 'Кредит', amount: 3000, cat: 'rent', day: 20 });
    await expect(page.locator('#recList')).toContainText('запишется 20 числа');
    expect((await page.evaluate(() => window.BudgetApp.state)).tx).toHaveLength(0);
  });

  test('«Записать и за этот месяц» выключено — без записи', async ({ page }) => {
    await fixClock(page);
    await open(page);
    await addRec(page, { name: 'Аренда', amount: 12000, cat: 'rent', day: 1, now: false });
    expect((await page.evaluate(() => window.BudgetApp.state)).tx).toHaveLength(0);
  });

  test('в новом месяце платёж записывается сам при открытии', async ({ page }) => {
    await fixClock(page);
    await open(page, { [KEY]: { recurring: [{ id: 'r1', name: 'Spotify', cat: 'fun', amount: 199, day: 3, last: '2026-10' }] } });
    const s = await page.evaluate(() => window.BudgetApp.state);
    expect(s.tx).toEqual([expect.objectContaining({ date: '2026-11-03', amount: 199, rec: 'r1' })]);
    expect(s.recurring[0].last).toBe('2026-11');
    await expect(page.locator('#toast')).toContainText('Регулярные платежи записаны');
  });

  test('редактирование и удаление платежа', async ({ page }) => {
    await fixClock(page);
    await open(page);
    await addRec(page, { name: 'Кредит', amount: 3000, cat: 'rent', day: 20 });
    await page.locator('#recList [data-rec]').click();
    await page.locator('#recAmount').fill('3500');
    await page.locator('#fsheetSave').click();
    await expect(page.locator('#recList')).toContainText('3 500 ₴');
    await page.locator('#recList [data-rec]').click();
    await page.locator('#recDelete').click();
    await expect(page.locator('#recList')).toContainText('Пока нет регулярных платежей');
  });
});

/* 7. Импорт выписки банка                                              */
test.describe('Импорт выписки банка', () => {
  const fixture = async (name) => (await import('node:fs')).readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');

  test('разбор выписки Monobank: только списания, категории по MCC и названию', async ({ page }) => {
    await open(page);
    const csv = await fixture('monobank.csv');
    const r = await page.evaluate((csv) => {
      const { parseBankCSV, guessCategory } = window.BudgetApp;
      return parseBankCSV(csv).map(x => ({ ...x, cat: guessCategory(x.note, x.mcc) }));
    }, csv);
    expect(r.map(x => [x.date, x.amount, x.note, x.cat])).toEqual([
      ['2026-11-14', 1241, 'Сільпо', 'food'],
      ['2026-11-13', 189, 'Uber', 'transport'],
      ['2026-11-11', 249, 'Netflix', 'fun'],
      ['2026-11-10', 356, 'Аптека Доброго Дня', 'health'],
      ['2026-11-09', 500, 'ФОП Іваненко', null],
    ]);
  });

  test('разбор выписки ПриватБанка (заголовок над таблицей, запятые в суммах)', async ({ page }) => {
    await open(page);
    const csv = await fixture('privatbank.csv');
    const r = await page.evaluate((csv) => {
      const { parseBankCSV, guessCategory } = window.BudgetApp;
      return parseBankCSV(csv).map(x => ({ ...x, cat: guessCategory(x.note + ' ' + x.bankCat, x.mcc) }));
    }, csv);
    expect(r.map(x => [x.date, x.amount, x.note, x.cat])).toEqual([
      ['2026-11-14', 320, 'АТБ-Маркет', 'food'],
      ['2026-11-13', 410, 'Львівські пляцки', 'fun'],
      ['2026-11-11', 1150, 'YASNO електроенергія', 'utilities'],
    ]);
  });

  test('импорт через интерфейс: «Другое» для неизвестных, повторный импорт без дублей', async ({ page }) => {
    await fixClock(page);
    await open(page);
    const file = new URL('./fixtures/monobank.csv', import.meta.url).pathname;
    await page.locator('#bankFile').setInputFiles(file);
    await expect(page.locator('#sheetTitle')).toContainText('Найдено 5 трат');
    await page.locator('#confirmBankImport').click();
    await expect(page.locator('#panel-spend')).toBeVisible();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(5);
    const s = await page.evaluate(() => window.BudgetApp.state);
    expect(s.categories.some(c => c.id === 'other')).toBe(true);
    expect(s.tx.find(x => x.note === 'ФОП Іваненко').cat).toBe('other');
    await page.locator('#bankFile').setInputFiles(file);
    await expect(page.locator('#toast')).toContainText('уже записаны');
  });

  test('не выписка — понятное сообщение', async ({ page }) => {
    await open(page);
    await page.locator('#bankFile').setInputFiles({ name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('a;b\n1;2') });
    await expect(page.locator('#toast')).toContainText('Не похоже на выписку');
  });
});

/* 8. Фактический доход                                                 */
test.describe('Фактический доход', () => {
  test('запись дохода: «получено из плана», в списке с плюсом, не влияет на траты', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    await page.locator('#addIncomeBtn').click();
    await expect(page.locator('#txKindSeg [data-kind="inc"]')).toHaveAttribute('aria-checked', 'true');
    await page.locator('#txAmount').fill('35000');
    await page.locator('#txCats [data-chip="salary"]').click();
    await page.locator('#fsheetSave').click();
    expect(await text(page, '#incomeGot')).toBe('35 000 ₴');
    expect(norm(await page.locator('#incomeInfo').innerText())).toContain('Ещё ожидается 8 000 ₴ из 43 000 ₴');
    expect(await text(page, '#spentTotal')).toBe('0 ₴');
    expect(norm(await page.locator('#txList [data-tx]').innerText())).toContain('+35 000 ₴');
  });
});

/* 9. Аналитика                                                         */
test.describe('Аналитика трат', () => {
  test('прогноз, сравнение с тем же периодом прошлого месяца, крупные траты', async ({ page }) => {
    await fixClock(page);
    await open(page, { [KEY]: { tx: [
      { id: 'a1', cat: 'food', amount: 6000, note: 'Сільпо', date: '2026-11-10' },
      { id: 'a2', cat: 'fun', amount: 1500, note: 'Концерт', date: '2026-11-12' },
      { id: 'b1', cat: 'food', amount: 4000, note: '', date: '2026-10-08' },
      { id: 'b2', cat: 'fun', amount: 1000, note: '', date: '2026-10-14' },
      { id: 'b3', cat: 'food', amount: 9000, note: '', date: '2026-10-25' }, // после 15-го — не сравниваем
    ] } });
    await goTab(page, 'spend');
    const row = async (id) => norm(await page.locator(`[data-analytics="${id}"]`).innerText());
    // 7 500 за 15 дней → 15 000 за 30 дней
    expect(await row('forecast')).toContain('Прогноз до конца месяца: 15 000 ₴');
    // 7 500 против 5 000 к 15-му числу → +50%
    expect(await row('compare')).toContain('+50%');
    expect(await row('cmp-food')).toContain('+50%');
    expect(await row('top')).toContain('Сільпо — 6 000 ₴');
  });

  test('без трат — подсказка', async ({ page }) => {
    await open(page);
    await goTab(page, 'spend');
    await expect(page.locator('#analytics')).toContainText('Запишите несколько трат');
  });
});

/* 11. Поиск и фильтр                                                   */
test.describe('Поиск и фильтр операций', () => {
  test('поиск по комментарию и сумме, фильтр по категории и доходам', async ({ page }) => {
    await fixClock(page);
    await open(page, { [KEY]: { tx: [
      { id: 'a1', cat: 'food', amount: 1240, note: 'Сільпо', date: '2026-11-10' },
      { id: 'a2', cat: 'food', amount: 320, note: 'АТБ', date: '2026-11-11' },
      { id: 'a3', cat: 'fun', amount: 249, note: 'Netflix', date: '2026-11-05' },
      { id: 'a4', kind: 'inc', src: 'salary', amount: 35000, note: '', date: '2026-11-01' },
    ] } });
    await goTab(page, 'spend');
    await expect(page.locator('#txList [data-tx]')).toHaveCount(4);
    await page.locator('#txSearch').fill('сільпо');
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
    await page.locator('#txSearch').fill('249');
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
    await page.locator('#txSearch').fill('ничего такого');
    await expect(page.locator('#txList')).toContainText('Ничего не найдено');
    await page.locator('#txSearch').fill('');
    await page.locator('#txFilter [data-chip="food"]').click();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(2);
    await page.locator('#txFilter [data-chip="inc"]').click();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(1);
    await page.locator('#txFilter [data-chip="all"]').click();
    await expect(page.locator('#txList [data-tx]')).toHaveCount(4);
  });
});

/* 12. Экспорт в CSV                                                    */
test.describe('Экспорт в CSV', () => {
  test('CSV для Excel: BOM, «;», защита от формул', async ({ page }) => {
    await page.addInitScript(() => { Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }); });
    await open(page, { [KEY]: { tx: [
      { id: 'a1', cat: 'food', amount: 1240, note: 'Сільпо; "акція"', date: '2026-11-10' },
      { id: 'a2', cat: 'fun', amount: 100, note: '=HYPERLINK("x")', date: '2026-11-11' },
      { id: 'a3', kind: 'inc', src: 'salary', amount: 35000, note: '', date: '2026-11-01' },
    ] } });
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#csvBtn').click()]);
    expect(download.suggestedFilename()).toMatch(/^budget-operations-\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = (await import('node:fs')).readFileSync(await download.path(), 'utf8');
    expect(csv.charCodeAt(0)).toBe(0xFEFF);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('Дата;Тип;Категория;Сумма, ₴;Комментарий');
    expect(lines[1]).toBe('2026-11-01;Доход;Зарплата;35000;');
    expect(lines[2]).toBe('2026-11-10;Трата;Продукты;1240;"Сільпо; ""акція"""');
    expect(lines[3]).toBe('2026-11-11;Трата;Развлечения;100;"\'=HYPERLINK(""x"")"');
  });
});

/* 13. Скрытие сумм и Face ID                                           */
test.describe('Скрытие сумм', () => {
  test('кнопка-глаз прячет суммы везде и сохраняется', async ({ page }) => {
    await open(page);
    await page.locator('#privacyBtn').click();
    await expect(page.locator('#privacyBtn')).toHaveAttribute('aria-pressed', 'true');
    expect(await text(page, '#floatValue')).toBe('••• ₴');
    expect(await page.locator('#in-salary').evaluate(el => getComputedStyle(el).webkitTextSecurity)).toBe('disc');
    await goTab(page, 'chart');
    expect(await text(page, '#remainder')).toBe('••• ₴');
    expect(await text(page, '#statIncome')).toBe('••• ₴');
    expect(norm(await page.locator('#tips').innerText())).not.toMatch(/\d \d{3} ₴/);
    await page.reload();
    expect(await text(page, '#remainder')).toBe('••• ₴');
    await page.locator('#privacyBtn').click();
    await expect.poll(() => text(page, '#remainder')).toBe('5 850 ₴');
  });
});

test.describe('Вход по Face ID', () => {
  async function virtualFaceId(page) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    return { cdp, authenticatorId };
  }

  test('включение, блокировка после перезапуска, разблокировка', async ({ page }) => {
    test.skip(!test.info().project.name.includes('chromium'), 'Виртуальный Face ID (WebAuthn) есть только в Chromium');
    await open(page);
    await virtualFaceId(page);
    await page.locator('#lockOn').check();
    await expect(page.locator('#toast')).toContainText('Вход по Face ID включён');
    await expect.poll(async () => (await stored(page))?.lock?.credId).toBeTruthy();
    await page.reload();
    await expect(page.locator('#lockScreen')).toBeVisible();
    await expect(page.locator('main')).toBeHidden();
    await page.locator('#unlockBtn').click();
    await expect(page.locator('#lockScreen')).toBeHidden();
    await expect(page.locator('main')).toBeVisible();
  });

  test('ключ удалён: после двух неудач можно отключить защиту', async ({ page }) => {
    test.skip(!test.info().project.name.includes('chromium'), 'Виртуальный Face ID (WebAuthn) есть только в Chromium');
    await open(page);
    const { cdp, authenticatorId } = await virtualFaceId(page);
    await page.locator('#lockOn').check();
    await expect.poll(async () => (await stored(page))?.lock?.credId).toBeTruthy();
    await cdp.send('WebAuthn.clearCredentials', { authenticatorId });
    await page.reload();
    await page.locator('#unlockBtn').click();
    await expect(page.locator('#lockMsg')).toContainText('Не удалось подтвердить');
    await page.locator('#unlockBtn').click();
    await page.locator('#lockHelp').click();
    await page.locator('#confirmUnlockReset').click();
    await expect(page.locator('#lockScreen')).toBeHidden();
    await expect.poll(async () => (await stored(page))?.lock).toBeNull();
  });

  test('без Face ID на устройстве переключатель не включается', async ({ page }) => {
    await page.addInitScript(() => { window.PublicKeyCredential = undefined; });
    await open(page);
    await page.locator('#lockOn').click();
    await expect(page.locator('#toast')).toContainText('Face ID недоступен');
    await expect(page.locator('#lockOn')).not.toBeChecked();
  });
});
