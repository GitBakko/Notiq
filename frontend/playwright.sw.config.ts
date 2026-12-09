import { defineConfig, devices } from '@playwright/test';

// Check del service worker: serve la build di PRODUZIONE (il SW esiste solo li', il dev server non lo registra).
// `vite preview` eredita server.proxy, quindi /api va al backend su :3001.
const PORT = process.env.E2E_SW_PORT ?? '4173';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'sw-api-cache.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'on-first-retry',
    locale: 'en',
    serviceWorkers: 'allow',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 300_000,
    // L'env di processo vince su .env.production: la WS deve puntare al preview; chiave root di test come nel dev server.
    env: { VITE_WS_URL: `ws://localhost:${PORT}/ws`, VITE_VAULT_E2E: '1' },
  },
});
