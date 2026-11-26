import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 30_000,
  expect: { timeout: 5_000, toHaveScreenshot: { maxDiffPixelRatio: 0.02 } },
  fullyParallel: true,
  workers: 4, // не перегружаем CDN (Tailwind, Chart.js)
  retries: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173', locale: 'ru-RU', colorScheme: 'light' },
  webServer: { command: 'node tests/server.mjs', url: 'http://localhost:4173', reuseExistingServer: true },
  // Основное целевое устройство — iPhone 14 Pro (393×852, @3x, Dynamic Island).
  projects: [
    { name: 'iphone14pro-safari', use: { ...devices['iPhone 14 Pro'] } },
    { name: 'iphone14pro-landscape', use: { ...devices['iPhone 14 Pro landscape'] } },
    { name: 'iphone14pro-chromium', use: { ...devices['iPhone 14 Pro'], browserName: 'chromium' } },
  ],
});
