import type { DBCore, Middleware } from 'dexie';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows of any stamped entity
type Row = Record<string, any>;
type Spec = Record<string, unknown>;

const STAMPED_TABLES = new Set(['notes', 'notebooks', 'tags', 'taskLists', 'kanbanBoards', 'kanbanColumns', 'kanbanCards']);

/** Copies of the rows written as 'synced' with `syncedAtMs: now`; the same array if none. A row written through a change
 *  spec without its own `syncStatus` key (an `update` of other fields) is not a new "synced" write: it keeps its stamp. */
export const stampSyncedValues = (values: readonly Row[], specOf: (row: Row) => Spec | undefined, now: number): readonly Row[] => {
  let changed = false;
  const out = values.map(v => {
    const spec = specOf(v);
    if (v?.syncStatus !== 'synced' || (spec && !('syncStatus' in spec))) return v;
    changed = true;
    return { ...v, syncedAtMs: now };
  });
  return changed ? out : values;
};

// One place for the stamp: every writer of a 'synced' row (push, SSE echo, refetch, reconcile, ...) gets it, from any tab.
export const syncStampMiddleware: Middleware<DBCore> = {
  stack: 'dbcore',
  name: 'syncStamp',
  create: down => ({
    ...down,
    table: name => {
      const table = down.table(name);
      if (!STAMPED_TABLES.has(name)) return table;
      return {
        ...table,
        mutate: req => {
          if ((req.type !== 'put' && req.type !== 'add') || !req.values.length) return table.mutate(req);
          const now = Date.now();
          const put = req.type === 'put' ? req : undefined;
          // bulkUpdate/upsert: `updates.keys` can be longer than `values`, so match by primary key, not by index.
          const bySpec = put?.updates && new Map(put.updates.keys.map((k, i) => [k, put.updates!.changeSpecs[i]]));
          const specOf = (r: Row) => (bySpec ? bySpec.get(r.id) : put?.changeSpec) || undefined;
          const values = stampSyncedValues(req.values, specOf, now);
          if (values === req.values) return table.mutate(req);
          const next = { ...req, values };
          if (put?.changeSpec && 'syncStatus' in put.changeSpec) Object.assign(next, { changeSpec: { ...put.changeSpec, syncedAtMs: now } });
          if (bySpec && put?.updates) {
            const stamped = new Set(values.filter((v, i) => v !== req.values[i]).map(v => v.id));
            Object.assign(next, {
              updates: {
                keys: put.updates.keys,
                changeSpecs: put.updates.changeSpecs.map((s, i) => (stamped.has(put.updates!.keys[i]) ? { ...s, syncedAtMs: now } : s)),
              },
            });
          }
          return table.mutate(next);
        },
      };
    },
  }),
};
