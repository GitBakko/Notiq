import { test, expect, type Page } from '@playwright/test';
import http from 'http';
import type { AddressInfo, Socket } from 'net';
import { registerAndLogin, createNote } from './helpers';

// Runs ONLY under `npm run test:e2e:sw` (playwright.sw.config.ts: production build + vite preview, service worker active).
// The dev server registers no service worker, so the main E2E suite cannot see api-cache at all.
//
// Regression: the NetworkFirst `api-cache` used to store the GETs made by syncPull. When the network failed, the SW
// answered the pull with a stale 200 and the pull pruned the local `synced` rows created after that response.

const PREVIEW_PORT = Number(process.env.E2E_SW_PORT ?? '4173');
const POSITIVE_CONTROL = '/api/notifications'; // a /api GET the app makes that is NOT a pull list: it must still be cached

// A fresh context: the first load installs the SW and autoUpdate reloads the page once it takes control, which would
// wipe the login form mid-fill. Getting control BEFORE registerAndLogin avoids that.
async function loginWithSw(page: Page, name: string): Promise<void> {
  await page.goto('/login');
  // The takeover may reload the page under us (evaluate then throws): just ask again.
  const controlled = () => page.evaluate(async () => { await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller; }).catch(() => false);
  if (!(await expect.poll(controlled, { timeout: 15000 }).toBe(true).then(() => true, () => false))) await page.reload(); // no claim: next load is controlled
  await expect.poll(controlled, { timeout: 15000 }).toBe(true);
  await page.waitForLoadState('load');
  await registerAndLogin(page, { name });
}

const cachedPaths = (page: Page): Promise<string[]> =>
  page.evaluate(async () => (await (await caches.open('api-cache')).keys()).map((r) => new URL(r.url).pathname));

type Row = { id: string; title?: string; boardId?: string; syncStatus?: string };
async function dexie(page: Page): Promise<{ notes: Row[]; boards: Row[]; columns: Row[]; cards: Row[]; queue: number }> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('NotiqDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const idb = open.result;
      const names = ['notes', 'kanbanBoards', 'kanbanColumns', 'kanbanCards', 'syncQueue'];
      const tx = idb.transaction(names, 'readonly');
      const out: Record<string, unknown[]> = {};
      for (const n of names) {
        const req = tx.objectStore(n).getAll();
        req.onsuccess = () => { out[n] = req.result; };
      }
      tx.oncomplete = () => {
        idb.close();
        resolve({ notes: out.notes, boards: out.kanbanBoards, columns: out.kanbanColumns, cards: out.kanbanCards, queue: out.syncQueue.length } as never);
      };
      tx.onerror = () => { idb.close(); reject(tx.error); };
    };
  }));
}

const isGet = (path: string) => (r: { url(): string; request(): { method(): string } }) =>
  new URL(r.url()).pathname === path && r.request().method() === 'GET';

// context.setOffline() does NOT cut the service worker's own fetches (the SW kept reaching the backend), so a real
// outage is modelled with a forwarder in front of the preview server that kills every connection while "down".
async function startForwarder(): Promise<{ origin: string; setDown(down: boolean): void; close(): Promise<void> }> {
  let down = false;
  const sockets = new Set<Socket>();
  const server = http.createServer((req, res) => {
    if (down) { req.socket.destroy(); return; }
    const up = http.request({ host: 'localhost', port: PREVIEW_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  server.on('upgrade', (_req, s) => s.destroy());
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  return {
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    setDown(d) { down = d; if (d) sockets.forEach((s) => s.destroy()); },
    close: () => new Promise<void>((resolve) => { sockets.forEach((s) => s.destroy()); server.close(() => resolve()); }),
  };
}

test.describe('service worker api-cache vs syncPull', () => {
  test('sync list GETs never enter api-cache', async ({ page }) => {
    test.setTimeout(120000);
    await loginWithSw(page, 'SW Cache A');

    await page.click('a[href="/kanban"]');
    await page.getByRole('button', { name: 'New Board' }).first().click();
    await page.fill('input[placeholder="Board title"]', 'SW Board');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await page.getByText('SW Board').click();
    await expect(page).toHaveURL(/\/kanban\?boardId=[^&]+/);
    const boardId = new URL(page.url()).searchParams.get('boardId')!;

    // Visit every pull source so each list GET has been made through the SW at least once.
    for (const path of ['/notes', '/notebooks', '/tags', '/tasks', '/kanban']) {
      const pulled = page.waitForResponse(isGet('/api/kanban/boards'), { timeout: 20000 }); // last list of a pull
      await page.goto(path);
      await pulled;
    }
    const detail = page.waitForResponse(isGet(`/api/kanban/boards/${boardId}`), { timeout: 20000 });
    await page.goto(`/kanban?boardId=${boardId}`);
    await detail;
    await page.waitForTimeout(1500); // let the SW finish its cache.put

    const cached = [...new Set(await cachedPaths(page))];
    test.info().annotations.push({ type: 'api-cache', description: cached.join(' ') });
    expect(cached, 'positive control: the SW still caches other /api GETs').toContain(POSITIVE_CONTROL);

    const pullPaths = [
      '/api/notes', '/api/notebooks', '/api/tags', '/api/tasklists', '/api/kanban/boards',
      `/api/kanban/boards/${boardId}`, '/api/share/notes/accepted', '/api/share/tasklists/accepted',
    ];
    expect(cached.filter((p) => pullPaths.includes(p))).toEqual([]);
  });

  test('a note and a board card pushed online survive a pull while offline', async ({ browser }) => {
    test.setTimeout(120000);
    const fwd = await startForwarder();
    const context = await browser.newContext({ baseURL: fwd.origin, serviceWorkers: 'allow', locale: 'en' });
    try {
      const page = await context.newPage();
      await loginWithSw(page, 'SW Cache B');

      // Cache warm-up: a pull with the SW in control, BEFORE any data exists (on the old predicate it stores empty lists).
      const warm = page.waitForResponse(isGet('/api/kanban/boards'), { timeout: 20000 });
      await page.reload();
      await warm;
      await page.waitForTimeout(1500);

      // Online: create everything with client-side navigation only, so no pull refreshes the cached lists afterwards.
      await createNote(page, 'SW offline note', 'body');
      await page.click('a[href="/kanban"]');
      await page.getByRole('button', { name: 'New Board' }).first().click();
      await page.fill('input[placeholder="Board title"]', 'SW offline board');
      await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
      await page.getByText('SW offline board').click();
      await page.getByRole('button', { name: 'Add card' }).first().click();
      const cardInput = page.locator('input[placeholder="Card title"]');
      await cardInput.fill('SW offline card');
      await cardInput.press('Enter');
      await expect(page.getByText('SW offline card')).toBeVisible({ timeout: 5000 });

      await expect.poll(async () => {
        const d = await dexie(page);
        const rows = [
          ...d.notes.filter((r) => r.title === 'SW offline note'),
          ...d.boards.filter((r) => r.title === 'SW offline board'),
          ...d.columns, ...d.cards.filter((r) => r.title === 'SW offline card'),
        ];
        return d.queue === 0 && rows.length >= 4 && rows.every((r) => r.syncStatus === 'synced');
      }, { timeout: 30000, intervals: [250, 500, 1000] }).toBe(true);

      // Precondition (guards against a false green): no cached list already contains the new data.
      const staleOrAbsent = await page.evaluate(async () => {
        const c = await caches.open('api-cache');
        for (const r of await c.keys()) {
          const u = new URL(r.url);
          if (['/api/notes', '/api/kanban/boards'].includes(u.pathname) && (await (await c.match(r))!.text()).includes('SW offline')) return false;
        }
        return true;
      });
      expect(staleOrAbsent, 'precondition: a pull refreshed the cache after the data was created').toBe(true);

      fwd.setDown(true); // real outage: every connection dies, the SW's fetch() rejects
      await page.reload(); // app shell from precache; useSync pulls on mount and the SW decides what that GET returns
      await page.waitForTimeout(8000); // a failed or stale pull has long finished by now

      const d = await dexie(page);
      const board = d.boards.find((r) => r.title === 'SW offline board');
      expect(d.notes.some((r) => r.title === 'SW offline note'), 'note pruned by an offline pull').toBe(true);
      expect(board, 'board pruned by an offline pull').toBeTruthy();
      expect(d.columns.some((r) => r.boardId === board?.id), 'columns pruned by an offline pull').toBe(true);
      expect(d.cards.some((r) => r.title === 'SW offline card'), 'card pruned by an offline pull').toBe(true);
      await expect(page.getByText('SW offline card')).toBeVisible({ timeout: 10000 });
    } finally {
      await context.close();
      await fwd.close();
    }
  });
});
