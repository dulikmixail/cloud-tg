import { defineConfig, devices } from '@playwright/test';

const channel = process.env['PLAYWRIGHT_CHANNEL'];
const port = Number(process.env['PLAYWRIGHT_PORT'] ?? '3100');
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PLAYWRIGHT_PORT must be an integer between 1 and 65535.');
}
const baseURL = `http://127.0.0.1:${String(port)}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        ...(channel ? { channel } : {}),
        viewport: { width: 1440, height: 1000 },
      },
    },
    {
      name: 'mobile',
      use: {
        ...devices['iPhone 13'],
        defaultBrowserType: 'chromium',
        ...(channel ? { channel } : {}),
      },
    },
  ],
  webServer: {
    command: `node node_modules/serve/build/main.js out --listen tcp://127.0.0.1:${String(port)}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
