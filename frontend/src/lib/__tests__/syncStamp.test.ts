import { describe, it, expect, vi } from 'vitest';
import type { DBCore, DBCoreMutateRequest } from 'dexie';
import { stampSyncedValues, syncStampMiddleware } from '../syncStamp';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest fake: rows of any entity
type Row = Record<string, any>;

const NOW = 1_700_000_000_000;
const STAMPED = ['notes', 'notebooks', 'tags', 'taskLists', 'kanbanBoards', 'kanbanColumns', 'kanbanCards'];

/** Runs `req` through the middleware over a stub `down`; returns the request that reached the stub. */
const run = (table: string, req: Row) => {
  const seen: Row[] = [];
  const down = {
    table: (name: string) => ({ name, mutate: vi.fn(async (r: Row) => { seen.push(r); return { numFailures: 0, failures: {} }; }) }),
  } as unknown as DBCore;
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const core = syncStampMiddleware.create(down);
    void core.table!(table).mutate(req as DBCoreMutateRequest);
  } finally {
    vi.mocked(Date.now).mockRestore();
  }
  return seen[0];
};

describe('syncStampMiddleware', () => {
  it.each(STAMPED)('%s: put, bulkPut and add stamp a synced row and leave created/updated rows alone', (t) => {
    for (const type of ['put', 'add'] as const) {
      const out = run(t, { type, values: [
        { id: 's', syncStatus: 'synced' }, { id: 'c', syncStatus: 'created' }, { id: 'u', syncStatus: 'updated' },
      ] });
      expect(out.values).toEqual([
        { id: 's', syncStatus: 'synced', syncedAtMs: NOW }, { id: 'c', syncStatus: 'created' }, { id: 'u', syncStatus: 'updated' },
      ]);
    }
  });

  it.each(['taskItems', 'syncQueue', 'other'])('%s: passes through untouched', (t) => {
    const req = { type: 'put', values: [{ id: 's', syncStatus: 'synced' }] };
    expect(run(t, req)).toBe(req);
  });

  it.each([{ type: 'delete', keys: ['a'] }, { type: 'deleteRange', range: {} }])('$type passes through untouched', (req) => {
    expect(run('notes', req)).toBe(req);
  });

  it('a changeSpec with syncStatus stamps the row and gains syncedAtMs', () => {
    const out = run('notes', { type: 'put', values: [{ id: 'a', syncStatus: 'synced', title: 'T', syncedAtMs: 5 }], changeSpec: { syncStatus: 'synced' } });
    expect(out.values[0].syncedAtMs).toBe(NOW);
    expect(out.changeSpec).toEqual({ syncStatus: 'synced', syncedAtMs: NOW });
  });

  it('a changeSpec without syncStatus keeps the old stamp', () => {
    const spec = { title: 'T' };
    const out = run('notes', { type: 'put', values: [{ id: 'a', syncStatus: 'synced', title: 'T', syncedAtMs: 5 }], changeSpec: spec });
    expect(out.values[0].syncedAtMs).toBe(5);
    expect(out.changeSpec).toBe(spec);
  });

  it('a changeSpec to a non-synced status does not stamp', () => {
    const out = run('notes', { type: 'put', values: [{ id: 'a', syncStatus: 'updated' }], changeSpec: { syncStatus: 'updated' } });
    expect(out.values[0]).not.toHaveProperty('syncedAtMs');
  });

  it('updates: matches the row by primary key even when keys is longer than values', () => {
    const out = run('notes', {
      type: 'put',
      keys: ['b'],
      values: [{ id: 'b', syncStatus: 'synced', syncedAtMs: 5 }],
      updates: { keys: ['a', 'b'], changeSpecs: [{ syncStatus: 'synced' }, { title: 'x' }] },
    });
    // 'b' has a spec without syncStatus: old stamp kept
    expect(out.values[0].syncedAtMs).toBe(5);

    const out2 = run('notes', {
      type: 'put',
      keys: ['b'],
      values: [{ id: 'b', syncStatus: 'synced' }],
      updates: { keys: ['a', 'b'], changeSpecs: [{ title: 'x' }, { syncStatus: 'synced' }] },
    });
    expect(out2.values[0].syncedAtMs).toBe(NOW);
    expect(out2.updates.keys).toEqual(['a', 'b']);
    expect(out2.updates.changeSpecs).toEqual([{ title: 'x' }, { syncStatus: 'synced', syncedAtMs: NOW }]);
  });

  it('does not mutate the caller objects', () => {
    const row = { id: 'a', syncStatus: 'synced' };
    const spec = { syncStatus: 'synced' };
    const req = { type: 'put', values: [row], changeSpec: spec };
    const out = run('notes', req);
    expect(out).not.toBe(req);
    expect(row).toEqual({ id: 'a', syncStatus: 'synced' });
    expect(spec).toEqual({ syncStatus: 'synced' });
    expect(req.values[0]).toBe(row);
  });

  it('a vault row differs only by syncedAtMs', () => {
    const row = { id: 'v', isVault: true, content: 'nv3.1.aa.bb', title: '', syncStatus: 'synced' };
    const out = run('notes', { type: 'put', values: [row] });
    expect(out.values[0]).toEqual({ ...row, syncedAtMs: NOW });
  });
});

describe('stampSyncedValues', () => {
  it('returns the same array when nothing is stamped', () => {
    const values = [{ id: 'a', syncStatus: 'created' }];
    expect(stampSyncedValues(values, () => undefined, NOW)).toBe(values);
  });
});
