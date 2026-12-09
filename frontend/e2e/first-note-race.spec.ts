import { test, expect } from '@playwright/test';
import { registerAndLogin } from './helpers';
import { apiFor, noteIdOf } from './vault-helpers';

// A new user clicks "New Note" before the first pull lands: the local "First Notebook" clashes (409) with the one
// the server seeded at registration. The pull must adopt the server notebook so the note still reaches the server.
test('first note created before the first pull reaches the server in the seeded notebook', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Registered before the login, so the first pull's GET /api/notebooks is held (POST goes through untouched).
  await page.route(/\/api\/notebooks(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await gate;
    await route.continue().catch(() => {}); // the page may be gone if the test already failed
  });

  try {
    await registerAndLogin(page, { name: 'First Note Race' });
    const api = await apiFor(page);

    const clash = page.waitForResponse(
      (r) => r.url().endsWith('/api/notebooks') && r.request().method() === 'POST' && r.status() === 409,
      { timeout: 30000 },
    );
    await page.getByRole('button', { name: 'New Note', exact: true }).click();
    await clash; // proves the race: the local notebook was POSTed while the pull was still held
    await expect(page).toHaveURL(/noteId=/);
    const id = noteIdOf(page);
    release();

    await expect
      .poll(async () => {
        const [noteRes, nbRes] = await Promise.all([api.get(`/api/notes/${id}`), api.get('/api/notebooks')]);
        if (noteRes.status() !== 200) return `note ${noteRes.status()}`;
        const notebooks: { id: string; name: string }[] = await nbRes.json();
        const seeded = notebooks.find((n) => n.name === 'First Notebook');
        return (await noteRes.json()).notebookId === seeded?.id ? 'ok' : 'wrong notebook';
      }, { timeout: 60000, intervals: [1000, 2000, 3000] })
      .toBe('ok');

    const notebooks: { name: string }[] = await (await api.get('/api/notebooks')).json();
    expect(notebooks).toHaveLength(1);

    await page.reload();
    await page.waitForLoadState('load');
    // Local Dexie must hold exactly one "First Notebook" (the adopted server one), not the local duplicate too.
    await expect
      .poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('NotiqDB');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const idb = open.result;
          if (!idb.objectStoreNames.contains('notebooks')) { idb.close(); resolve(-1); return; }
          const all = idb.transaction('notebooks', 'readonly').objectStore('notebooks').getAll();
          all.onerror = () => { idb.close(); reject(all.error); };
          all.onsuccess = () => {
            idb.close();
            resolve((all.result as { name: string }[]).filter((n) => n.name === 'First Notebook').length);
          };
        };
      })), { timeout: 30000 })
      .toBe(1);
    await api.dispose();
  } finally {
    release();
  }
});

// Same clash, but the first pull already landed (empty) before the local notebook existed: the push-side 409 must
// trigger an immediate pull, so the note reaches the server well before the 30 s periodic tick.
test('first note reaches the server quickly when the first pull landed before the local notebook', async ({ page }) => {
  // Fake an empty notebook list until the 409 is seen: answering only the FIRST GET hit UI queries as often as the pull.
  let clashed = false;
  await page.route(/\/api\/notebooks(\?.*)?$/, async (route) => {
    if (route.request().method() === 'POST') {
      const response = await route.fetch().catch(() => null); // the page may be gone if the test already failed
      if (!response) return;
      if (response.status() === 409) clashed = true; // set before the browser sees the 409, so the follow-up pull is real
      return route.fulfill({ response }).catch(() => {});
    }
    if (!clashed) return route.fulfill({ json: [] }).catch(() => {});
    await route.continue().catch(() => {});
  });

  try {
    await registerAndLogin(page, { name: 'First Note Fast' });
    const api = await apiFor(page);

    const clash = page.waitForResponse(
      (r) => r.url().endsWith('/api/notebooks') && r.request().method() === 'POST' && r.status() === 409,
      { timeout: 30000 },
    );
    await page.getByRole('button', { name: 'New Note', exact: true }).click();
    await clash;
    await expect(page).toHaveURL(/noteId=/);
    const id = noteIdOf(page);

    await expect
      .poll(async () => {
        const [noteRes, nbRes] = await Promise.all([api.get(`/api/notes/${id}`), api.get('/api/notebooks')]);
        if (noteRes.status() !== 200) return `note ${noteRes.status()}`;
        const notebooks: { id: string; name: string }[] = await nbRes.json();
        const seeded = notebooks.find((n) => n.name === 'First Notebook');
        return (await noteRes.json()).notebookId === seeded?.id ? 'ok' : 'wrong notebook';
      }, { timeout: 10000, intervals: [1000, 2000, 3000] })
      .toBe('ok');

    const notebooks: { name: string }[] = await (await api.get('/api/notebooks')).json();
    expect(notebooks).toHaveLength(1);
    await api.dispose();
  } finally {
    await page.unroute(/\/api\/notebooks(\?.*)?$/).catch(() => {});
  }
});
