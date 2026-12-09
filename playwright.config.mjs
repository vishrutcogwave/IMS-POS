import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const localEnv = Object.fromEntries(
  (fs.existsSync('.env') ? fs.readFileSync('.env', 'utf8') : '')
    .split(/\r?\n/)
    .filter(line => line.trim() && !line.trimStart().startsWith('#'))
    .map(line => {
      const index = line.indexOf('=');
      return index < 0 ? null : [line.slice(0, index).trim(), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')];
    })
    .filter(Boolean),
);

const baseURL = process.env.POS_UI_BASE_URL || 'http://127.0.0.1:5173';
const hostname = new URL(baseURL).hostname;
if (!['127.0.0.1', 'localhost'].includes(hostname)) {
  throw new Error('UI tests are restricted to localhost. Set POS_UI_BASE_URL to a localhost URL.');
}

const tenant = process.env.POS_UI_TENANT || localEnv.APP_SEED_TENANT || 'saffron';
const email = process.env.POS_UI_EMAIL || localEnv.APP_SEED_EMAIL || 'owner@saffron.test';
const password = process.env.POS_UI_PASSWORD || localEnv.DEMO_PASSWORD;
if (!password) {
  throw new Error('Set POS_UI_PASSWORD or configure DEMO_PASSWORD in the local .env file.');
}

export const uiLogin = { tenant, email, password };

export default defineConfig({
  testDir: './ui-tests',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    browserName: 'chromium',
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  webServer: {
    command: 'npm --prefix frontend run dev -- --host 127.0.0.1 --strictPort',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
