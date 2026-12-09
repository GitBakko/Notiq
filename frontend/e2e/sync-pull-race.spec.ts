import { test, expect, type Page } from '@playwright/test';
import { createNote, registerAndLogin } from './helpers';
import { noteIdOf } from './vault-helpers';

const NOTES_LIST = /\/api\/notes\?includeTrashed=true&all=1/;

/** The raw Dexie row of a note, or null. */
const noteRow = (page: Page, id: string) =>
  page.evaluate((noteId) => new Promise<{ syncStatus: string; syncedAtMs?: number } | null>((resolve, reject) => {
    const open = indexedDB.open('NotiqDB');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const idb = open.result;
      if (!idb.objectStoreNames.contains('notes')) { idb.close(); resolve(null); return; }
      const get = idb.transaction('notes', 'readonly').objectStore('notes').get(noteId);
      get.onerror = () => { idb.close(); reject(get.error); };
      get.onsuccess = () => { idb.close(); resolve((get.result as { syncStatus: string; syncedAtMs?: number } | undefined) ?? null); };
    };
  }), id);

// Records every delete/clear on the 'notes' store (Dexie deletes via store.delete(key|range) and store.clear()), so a
// test can tell "never deleted" from "deleted by a stale pull, then re-added by a later one". Init script: runs on reloads too.
const recordNoteDeletes = (page: Page) =>
  page.addInitScript(() => {
    type Rec = string | { lower: string | null; upper: string | null } | { clear: true };
    const w = window as unknown as { __deletedNoteKeys: Rec[] };
    w.__deletedNoteKeys = [];
    const origDelete = IDBObjectStore.prototype.delete;
    const origClear = IDBObjectStore.prototype.clear;
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (this.name === 'notes') {
        if (key instanceof IDBKeyRange) {
          w.__deletedNoteKeys.push({
            lower: key.lower === undefined ? null : String(key.lower),
            upper: key.upper === undefined ? null : String(key.upper),
          });
        } else w.__deletedNoteKeys.push(String(key));
      }
      return origDelete.call(this, key);
    };
    IDBObjectStore.prototype.clear = function (this: IDBObjectStore) {
      if (this.name === 'notes') w.__deletedNoteKeys.push({ clear: true });
      return origClear.call(this);
    };
  });

/** Asserts no delete/clear/range-delete on the notes store of this page ever covered the note (open bounds treated as closed). */
const expectNeverDeleted = async (page: Page, id: string) => {
  const recs = await page.evaluate(() => (window as unknown as { __deletedNoteKeys: unknown[] }).__deletedNoteKeys);
  const covers = (r: unknown) => {
    if (typeof r === 'string') return r === id;
    const o = r as { clear?: true; lower?: string | null; upper?: string | null };
    return o.clear === true || ((o.lower == null || id >= o.lower) && (o.upper == null || id <= o.upper));
  };
  expect(recs.filter(covers)).toEqual([]);
};

// syncPull deletes local 'synced' rows its server snapshot lacks. A note whose CREATE is pushed AFTER the server
// built the snapshot, and marked synced BEFORE the pull's Dexie transaction runs, used to vanish locally until the
// next pull. The notes GET is held here: the snapshot is taken immediately (without the new note), the response
// is delivered only after the note has been created, pushed and marked synced.
test('a note pushed while the pull is in flight survives that pull', async ({ page }) => {
  await recordNoteDeletes(page);
  let firstPullDone = false;
  page.on('response', (r) => { if (NOTES_LIST.test(r.url()) && r.ok()) firstPullDone = true; });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let armed = false;
  let snapshotTaken = false;

  try {
    await registerAndLogin(page, { name: 'Pull Race' });
    await expect.poll(() => firstPullDone, { timeout: 30000 }).toBe(true);

    await page.route(NOTES_LIST, async (route) => {
      if (!armed) return route.continue().catch(() => {}); // the page may be gone if the test already failed
      armed = false; // only the first pull after arming is held
      const resp = await route.fetch().catch(() => null); // snapshot taken NOW, without the note created below
      if (!resp) return;
      snapshotTaken = true;
      await gate;
      await route.fulfill({ response: resp }).catch(() => {});
    });
    armed = true;
    await page.reload(); // the mount pull hangs on the notes GET
    await expect.poll(() => snapshotTaken, { timeout: 30000 }).toBe(true);

    const title = `Pull race ${Date.now()}`;
    const posted = page.waitForResponse(
      (r) => r.url().endsWith('/api/notes') && r.request().method() === 'POST' && r.ok(),
      { timeout: 30000 },
    );
    await createNote(page, title);
    await posted;
    const id = noteIdOf(page);

    // The race condition itself: pushed and marked synced while the pull is still waiting for its response.
    await expect
      .poll(async () => (await noteRow(page, id))?.syncStatus, { timeout: 30000, intervals: [250, 500, 1000] })
      .toBe('synced');

    // The pull continues right after the notes block with the shared-notes GET: its request marks the prune as done.
    const sharedPull = page.waitForRequest((r) => r.url().includes('/api/share/notes/accepted'), { timeout: 30000 });
    release();
    await sharedPull;

    for (let i = 0; i < 8; i++) {
      expect(await noteRow(page, id)).not.toBeNull();
      await page.waitForTimeout(250);
    }
    await expect(page.getByText(title).first()).toBeVisible();
    await expectNeverDeleted(page, id); // present at the end is not enough: a later pull could have re-added it
  } finally {
    release();
  }
});

// Same race, but the push happens in ANOTHER tab of the same browser (shared IndexedDB, separate memory): only a
// stamp written to Dexie by that push can tell this tab's pull that the row is newer than its snapshot.
test('a note pushed by another tab while the pull is in flight survives that pull', async ({ page, context }) => {
  await recordNoteDeletes(page); // tab A only: it is the one holding the stale snapshot
  let firstPullDone = false;
  page.on('response', (r) => { if (NOTES_LIST.test(r.url()) && r.ok()) firstPullDone = true; });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let armed = false;
  let snapshotTaken = false;

  try {
    await registerAndLogin(page, { name: 'Pull Race Tabs' });
    await expect.poll(() => firstPullDone, { timeout: 30000 }).toBe(true);

    await page.route(NOTES_LIST, async (route) => {
      if (!armed) return route.continue().catch(() => {}); // the page may be gone if the test already failed
      armed = false; // only the first pull after arming is held
      const resp = await route.fetch().catch(() => null); // snapshot taken NOW, without the note created in tab B
      if (!resp) return;
      snapshotTaken = true;
      await gate;
      await route.fulfill({ response: resp }).catch(() => {});
    });
    armed = true;
    await page.reload(); // tab A's mount pull hangs on the notes GET
    await expect.poll(() => snapshotTaken, { timeout: 30000 }).toBe(true);

    // Tab B shares storage (and the login) with tab A; its routes are not held.
    const tabB = await context.newPage();
    await tabB.goto('/notes');
    await expect(tabB.getByTestId('sidebar-item-notes')).toBeVisible({ timeout: 30000 });

    const title = `Pull race tabs ${Date.now()}`;
    const posted = tabB.waitForResponse(
      (r) => r.url().endsWith('/api/notes') && r.request().method() === 'POST' && r.ok(),
      { timeout: 30000 },
    );
    await createNote(tabB, title);
    await posted;
    const id = noteIdOf(tabB);

    // Marked synced by tab B's push while tab A's pull is still waiting for its (stale) response.
    await expect
      .poll(async () => (await noteRow(tabB, id))?.syncStatus, { timeout: 30000, intervals: [250, 500, 1000] })
      .toBe('synced');

    const sharedPull = page.waitForRequest((r) => r.url().includes('/api/share/notes/accepted'), { timeout: 30000 });
    release();
    await sharedPull;

    for (let i = 0; i < 8; i++) {
      expect(await noteRow(page, id)).not.toBeNull();
      expect(await noteRow(tabB, id)).not.toBeNull();
      await page.waitForTimeout(250);
    }

    // The row tab A kept carries a push stamp (an unstamped copy would only have survived by luck), and tab A's pull never deleted it.
    expect(typeof (await noteRow(page, id))?.syncedAtMs).toBe('number');
    await expectNeverDeleted(page, id);
  } finally {
    release();
  }
});
