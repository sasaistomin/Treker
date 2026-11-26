import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  expect: { timeout: 5_000, toHaveScreenshot: { maxDiffPixelRatio: 0.02 } },
  fullyParallel: true,
  workers: 4,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  // Service Worker в тестах выключен (кэш мешал бы подменять сеть); отдельный тест включает его явно
  // trace: при падении сохраняется запись (шаги, DOM, сеть, консоль) — чтобы разобрать редкие сбои
  use: { baseURL: 'http://localhost:4173', locale: 'ru-RU', colorScheme: 'light', serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: { command: 'node tests/server.mjs', url: 'http://localhost:4173', reuseExistingServer: true },
  // Основное целевое устройство — iPhone 14 Pro (393×852, @3x, Dynamic Island).
  projects: [
    { name: 'iphone14pro-safari', use: { ...devices['iPhone 14 Pro'] } },
    { name: 'iphone14pro-landscape', use: { ...devices['iPhone 14 Pro landscape'] } },
    { name: 'iphone14pro-chromium', use: { ...devices['iPhone 14 Pro'], browserName: 'chromium' } },
  ],
});
