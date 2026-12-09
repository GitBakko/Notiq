import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// vi.hoisted() — variables available inside vi.mock() factory functions
// vi.mock calls are hoisted to the top of the file, so they can only reference
// variables created via vi.hoisted().
// ---------------------------------------------------------------------------

const { mockDb, mockApi, mockAuthStore } = vi.hoisted(() => {
  /**
   * Creates a chainable Dexie-like table mock.
   * Supports .where().equals().toArray(), .where().notEqual().toArray(),
   * .where().equals().filter().toArray(), .where().equals().delete(),
   * .filter().toArray(), .orderBy().toArray(), .and(fn).toArray(), etc.
   */
  const createTable = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock: Dexie table is a recursive self-referential proxy
    const table: Record<string, any> = {
      where: vi.fn().mockImplementation(() => table),
      equals: vi.fn().mockImplementation(() => table),
      notEqual: vi.fn().mockImplementation(() => table),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock callback
      and: vi.fn().mockImplementation((fn: any) => {
        table._andFn = fn;
        return table;
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock callback
      filter: vi.fn().mockImplementation((fn: any) => {
        table._filterFn = fn;
        return table;
      }),
      toArray: vi.fn().mockResolvedValue([]),
      put: vi.fn().mockResolvedValue(undefined),
      bulkPut: vi.fn().mockResolvedValue(undefined),
      bulkDelete: vi.fn().mockResolvedValue(undefined),
      bulkGet: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
      delete: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(1),
      add: vi.fn().mockResolvedValue(1),
      orderBy: vi.fn().mockImplementation(() => table),
    };
    return table;
  };

  const mockDb = {
    notes: createTable(),
    notebooks: createTable(),
    tags: createTable(),
    taskLists: createTable(),
    taskItems: createTable(),
    kanbanBoards: createTable(),
    kanbanColumns: createTable(),
    kanbanCards: createTable(),
    syncQueue: createTable(),
    // Dexie transaction: db.transaction('rw', db.table1, db.table2, async () => { ... })
    // The callback is always the LAST argument.
    transaction: vi.fn(async (...args: unknown[]) => {
      const fn = args[args.length - 1];
      if (typeof fn === 'function') return (fn as () => unknown)();
    }),
  };

  const mockApi = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  };

  const mockAuthStore = {
    getState: vi.fn(() => ({ user: { id: 'user-1' } })),
  };

  return { mockDb, mockApi, mockAuthStore };
});

// ---------------------------------------------------------------------------
// vi.mock — uses the hoisted variables
// ---------------------------------------------------------------------------

vi.mock('../../../lib/db', () => ({ db: mockDb }));
vi.mock('../../../lib/api', () => ({ default: mockApi }));
vi.mock('../../../store/authStore', () => ({ useAuthStore: mockAuthStore }));
const { mockToast, mockQueryClient } = vi.hoisted(() => {
  // toast() itself must be callable (contentDeferred), plus toast.error()
  const mockToast = Object.assign(vi.fn(), { error: vi.fn() });
  return { mockToast, mockQueryClient: { invalidateQueries: vi.fn() } };
});
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('../../../lib/queryClient', () => ({ default: mockQueryClient }));
vi.mock('i18next', () => ({ default: { t: (k: string) => k } }));

// ---------------------------------------------------------------------------
// Import the module under test (AFTER mocks are registered)
// ---------------------------------------------------------------------------

import { syncPull, syncPush, retryFailedSyncItems, takeNotebookCreateConflict } from '../syncService';
import { stampSyncedValues } from '../../../lib/syncStamp';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Reset all mock return values to empty defaults */
const resetAllTableMocks = () => {
  for (const key of Object.keys(mockDb)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock: dynamic table access by key
    const table = (mockDb as Record<string, any>)[key];
    if (table && typeof table === 'object' && 'toArray' in table) {
      // Reset chainable methods to return `table` itself
      table.where.mockImplementation(() => table);
      table.equals.mockImplementation(() => table);
      table.notEqual.mockImplementation(() => table);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock callback
      table.and.mockImplementation((fn: any) => { table._andFn = fn; return table; });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock callback
      table.filter.mockImplementation((fn: any) => { table._filterFn = fn; return table; });
      table.orderBy.mockImplementation(() => table);
      // Reset terminal methods
      table.toArray.mockResolvedValue([]);
      table.put.mockResolvedValue(undefined);
      table.bulkPut.mockResolvedValue(undefined);
      table.bulkDelete.mockResolvedValue(undefined);
      table.bulkGet.mockResolvedValue([]);
      table.get.mockResolvedValue(null);
      table.count.mockResolvedValue(0);
      table.delete.mockResolvedValue(undefined);
      table.update.mockResolvedValue(1);
      table.add.mockResolvedValue(1);
    }
  }
  // Reset transaction mock
  mockDb.transaction.mockImplementation(async (...args: unknown[]) => {
    const fn = args[args.length - 1];
    if (typeof fn === 'function') return (fn as () => unknown)();
  });
  // Reset auth store
  mockAuthStore.getState.mockReturnValue({ user: { id: 'user-1' } });
};

beforeEach(() => {
  vi.clearAllMocks();
  resetAllTableMocks();
});

// ===================================================================
// syncPull
// ===================================================================
describe('syncPull', () => {
  // -----------------------------------------------------------------
  // Notebooks
  // -----------------------------------------------------------------
  describe('notebooks', () => {
    it('pulls notebooks from server and stores in Dexie', async () => {
      const serverNotebooks = [
        { id: 'nb-1', name: 'Work', userId: 'user-1', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        { id: 'nb-2', name: 'Personal', userId: 'user-1', createdAt: '2026-01-02', updatedAt: '2026-01-02' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notebooks') return Promise.resolve({ data: serverNotebooks });
        return Promise.resolve({ data: [] });
      });

      // No dirty notebooks, no local synced
      mockDb.notebooks.toArray.mockImplementation(() => {
        return Promise.resolve([]);
      });

      await syncPull();

      expect(mockApi.get).toHaveBeenCalledWith('/notebooks');
      expect(mockDb.notebooks.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'nb-1', name: 'Work', syncStatus: 'synced' }),
          expect.objectContaining({ id: 'nb-2', name: 'Personal', syncStatus: 'synced' }),
        ]),
      );
    });

    it('preserves dirty notebooks during pull (local wins temporarily)', async () => {
      const serverNotebooks = [
        { id: 'nb-1', name: 'Server Name', userId: 'user-1', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        { id: 'nb-2', name: 'Clean', userId: 'user-1', createdAt: '2026-01-02', updatedAt: '2026-01-02' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notebooks') return Promise.resolve({ data: serverNotebooks });
        return Promise.resolve({ data: [] });
      });

      let notebookToArrayCallCount = 0;
      mockDb.notebooks.toArray.mockImplementation(() => {
        notebookToArrayCallCount++;
        if (notebookToArrayCallCount === 1) {
          // Dirty notebook nb-1 exists locally
          return Promise.resolve([{ id: 'nb-1', name: 'Local Edit', syncStatus: 'updated' }]);
        }
        return Promise.resolve([]);
      });

      await syncPull();

      // bulkPut should only contain nb-2 (nb-1 is dirty, filtered out)
      const bulkPutCall = mockDb.notebooks.bulkPut.mock.calls[0]?.[0];
      expect(bulkPutCall).toHaveLength(1);
      expect(bulkPutCall[0]).toEqual(expect.objectContaining({ id: 'nb-2' }));
    });

    it('deletes synced notebooks missing from server', async () => {
      const serverNotebooks = [
        { id: 'nb-1', name: 'Kept', userId: 'user-1', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notebooks') return Promise.resolve({ data: serverNotebooks });
        return Promise.resolve({ data: [] });
      });

      let notebookToArrayCallCount = 0;
      mockDb.notebooks.toArray.mockImplementation(() => {
        notebookToArrayCallCount++;
        if (notebookToArrayCallCount === 1) return Promise.resolve([]); // no dirty
        if (notebookToArrayCallCount === 2) {
          // Local has nb-1 and nb-old (synced), server only has nb-1
          return Promise.resolve([
            { id: 'nb-1', syncStatus: 'synced' },
            { id: 'nb-old', syncStatus: 'synced' },
          ]);
        }
        return Promise.resolve([]);
      });

      await syncPull();

      expect(mockDb.notebooks.bulkDelete).toHaveBeenCalledWith(['nb-old']);
    });

    it('prevents zombie resurrection for deleted notebooks', async () => {
      const serverNotebooks = [
        { id: 'nb-zombie', name: 'Zombie', userId: 'user-1', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
        { id: 'nb-alive', name: 'Alive', userId: 'user-1', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notebooks') return Promise.resolve({ data: serverNotebooks });
        return Promise.resolve({ data: [] });
      });

      // No dirty notebooks
      mockDb.notebooks.toArray.mockResolvedValue([]);

      // syncQueue has a pending DELETE for nb-zombie
      mockDb.syncQueue.toArray.mockResolvedValue([
        { id: 100, type: 'DELETE', entity: 'NOTEBOOK', entityId: 'nb-zombie', userId: 'user-1', createdAt: Date.now() },
      ]);

      await syncPull();

      // nb-zombie should NOT be in the bulkPut call
      const bulkPutCall = mockDb.notebooks.bulkPut.mock.calls[0]?.[0];
      expect(bulkPutCall).toBeDefined();
      const ids = bulkPutCall.map((n: { id: string }) => n.id);
      expect(ids).not.toContain('nb-zombie');
      expect(ids).toContain('nb-alive');
    });
  });

  // -----------------------------------------------------------------
  // Notes
  // -----------------------------------------------------------------
  describe('notes', () => {
    it('pulls notes and preserves local content field', async () => {
      const serverNotes = [
        {
          id: 'note-1', title: 'Test', notebookId: 'nb-1', userId: 'user-1',
          isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
          tags: [], attachments: [],
          // Server does NOT send content (lightweight response)
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: serverNotes });
        return Promise.resolve({ data: [] });
      });

      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      // bulkGet for preserving local content
      mockDb.notes.bulkGet.mockResolvedValue([
        { id: 'note-1', content: '<p>My local content</p>' },
      ]);

      await syncPull();

      const bulkPutCall = mockDb.notes.bulkPut.mock.calls[0]?.[0];
      expect(bulkPutCall).toBeDefined();
      expect(bulkPutCall[0]).toEqual(expect.objectContaining({
        id: 'note-1',
        content: '<p>My local content</p>',
        ownership: 'owned',
        syncStatus: 'synced',
      }));
    });

    it('fetches full content once when a synced note leaves the vault', async () => {
      const serverNote = {
        id: 'note-1', title: 'Plain', notebookId: 'nb-1', userId: 'user-1', isVault: false,
        isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01', tags: [], attachments: [],
      };
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: [serverNote] });
        if (url === '/notes/note-1') return Promise.resolve({ data: { content: '<p>Full server content</p>' } });
        return Promise.resolve({ data: [] });
      });
      mockDb.notes.bulkGet.mockResolvedValue([{ id: 'note-1', isVault: true, content: 'nv3.old' }]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', isVault: true, syncStatus: 'synced' });

      await syncPull();

      expect(mockApi.get).toHaveBeenCalledWith('/notes/note-1');
      expect(mockDb.notes.put).toHaveBeenCalledWith(expect.objectContaining({
        id: 'note-1', isVault: false, content: '<p>Full server content</p>',
      }));
    });

    it('keeps the previous empty-content fallback when fetching a note leaving the vault fails', async () => {
      const serverNote = {
        id: 'note-1', title: 'Plain', notebookId: 'nb-1', userId: 'user-1', isVault: false,
        isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01', tags: [], attachments: [],
      };
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: [serverNote] });
        if (url === '/notes/note-1') return Promise.reject(new Error('offline'));
        return Promise.resolve({ data: [] });
      });
      mockDb.notes.bulkGet.mockResolvedValue([{ id: 'note-1', isVault: true, content: 'nv3.old' }]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', isVault: true, syncStatus: 'synced' });

      await syncPull();

      expect(mockDb.notes.put).toHaveBeenCalledWith(expect.objectContaining({
        id: 'note-1', isVault: false, content: '',
      }));
    });

    it('prevents zombie resurrection for deleted notes', async () => {
      const serverNotes = [
        {
          id: 'note-zombie', title: 'Zombie', notebookId: 'nb-1', userId: 'user-1',
          isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
          tags: [], attachments: [],
        },
        {
          id: 'note-alive', title: 'Alive', notebookId: 'nb-1', userId: 'user-1',
          isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
          tags: [], attachments: [],
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: serverNotes });
        return Promise.resolve({ data: [] });
      });

      // No dirty notes
      mockDb.notes.toArray.mockResolvedValue([]);

      // syncQueue has a pending DELETE for note-zombie
      mockDb.syncQueue.toArray.mockResolvedValue([
        { id: 99, type: 'DELETE', entity: 'NOTE', entityId: 'note-zombie', userId: 'user-1', createdAt: Date.now() },
      ]);

      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      // note-zombie should NOT be in the bulkPut call
      const notesBulkPutCall = mockDb.notes.bulkPut.mock.calls[0]?.[0];
      if (notesBulkPutCall) {
        const ids = notesBulkPutCall.map((n: { id: string }) => n.id);
        expect(ids).not.toContain('note-zombie');
        expect(ids).toContain('note-alive');
      }
    });

    it('deletes synced owned notes missing from server', async () => {
      // Server has note-1 only
      const serverNotes = [
        {
          id: 'note-1', title: 'Kept', notebookId: 'nb-1', userId: 'user-1',
          isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
          tags: [], attachments: [],
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: serverNotes });
        return Promise.resolve({ data: [] });
      });

      let notesTransactionToArrayCalls = 0;
      mockDb.notes.toArray.mockImplementation(() => {
        notesTransactionToArrayCalls++;
        if (notesTransactionToArrayCalls === 1) return Promise.resolve([]); // dirty
        if (notesTransactionToArrayCalls === 2) {
          // allLocalSyncedNotes — owned synced notes
          return Promise.resolve([
            { id: 'note-1', ownership: 'owned', syncStatus: 'synced' },
            { id: 'note-gone', ownership: 'owned', syncStatus: 'synced' },
          ]);
        }
        return Promise.resolve([]);
      });

      mockDb.syncQueue.toArray.mockResolvedValue([]); // no pending deletes
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.notes.bulkDelete).toHaveBeenCalledWith(['note-gone']);
    });

    it('requests the unpaginated notes list (all=1)', async () => {
      await syncPull();
      expect(mockApi.get).toHaveBeenCalledWith('/notes?includeTrashed=true&all=1');
    });

    it('deletes nothing when server returns all 120 synced local notes', async () => {
      const mk = (i: number) => ({
        id: `note-${i}`, title: `N${i}`, notebookId: 'nb-1', userId: 'user-1',
        isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
        tags: [], attachments: [],
      });
      const serverNotes = Array.from({ length: 120 }, (_, i) => mk(i));
      const localNotes = serverNotes.map(n => ({ id: n.id, ownership: 'owned', syncStatus: 'synced' }));

      mockApi.get.mockImplementation((url: string) =>
        Promise.resolve({ data: url === '/notes?includeTrashed=true&all=1' ? serverNotes : [] }),
      );
      let calls = 0;
      mockDb.notes.toArray.mockImplementation(() => {
        calls++;
        return Promise.resolve(calls === 1 ? [] : calls === 2 ? localNotes : []);
      });
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.notes.bulkDelete).not.toHaveBeenCalled();
    });

    it('deletes no local notes when the notes GET rejects', async () => {
      // Both note GETs reject, so neither the owned nor the shared block may delete anything.
      mockApi.get.mockImplementation((url: string) =>
        url === '/notes?includeTrashed=true&all=1' || url === '/share/notes/accepted'
          ? Promise.reject(new Error('boom'))
          : Promise.resolve({ data: [] }),
      );
      // A synced local row exists: a rejected GET treated as an empty list would delete it.
      mockDb.notes.toArray.mockResolvedValue([{ id: 'note-1', ownership: 'owned', syncStatus: 'synced' }]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.notes.bulkDelete).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // Shared Notes
  // -----------------------------------------------------------------
  describe('shared notes', () => {
    it('pulls shared notes with ownership="shared"', async () => {
      const sharedNotes = [
        {
          id: 'shared-1', title: 'Shared Note', notebookId: 'nb-other', userId: 'user-2',
          isTrashed: false, createdAt: '2026-01-01', updatedAt: '2026-01-01',
          tags: [], attachments: [],
          _sharedPermission: 'WRITE' as const,
          user: { id: 'user-2', name: 'Other', email: 'other@test.com' },
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/share/notes/accepted') return Promise.resolve({ data: sharedNotes });
        return Promise.resolve({ data: [] });
      });

      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      // Find the bulkPut call for shared notes
      const allBulkPutCalls = mockDb.notes.bulkPut.mock.calls;
      const sharedBulkPutCall = allBulkPutCalls.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest mock call inspection: array items are untyped
        (call: unknown[]) => (call[0] as any[])?.some?.((n: any) => n.ownership === 'shared'),
      );

      expect(sharedBulkPutCall).toBeDefined();
      expect(sharedBulkPutCall![0][0]).toEqual(expect.objectContaining({
        id: 'shared-1',
        ownership: 'shared',
        sharedPermission: 'WRITE',
        syncStatus: 'synced',
      }));
    });

    it('prevents zombie resurrection for shared notes with pending DELETE', async () => {
      // Pending DELETE for shared-z1 in the queue
      const pendingDelete = {
        id: 905, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'shared-z1',
        userId: 'user-1', data: {}, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([pendingDelete]);

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/share/notes/accepted') {
          return Promise.resolve({
            data: [
              { id: 'shared-z1', title: 'Zombie', _sharedPermission: 'WRITE', user: null },
              { id: 'shared-ok', title: 'Fine', _sharedPermission: 'READ', user: null },
            ],
          });
        }
        return Promise.resolve({ data: [] });
      });

      await syncPull();

      // bulkPut on notes must never include the pending-delete shared note
      const allBulkPuts = mockDb.notes.bulkPut.mock.calls.flatMap((c: unknown[][]) => c[0] as { id: string }[]);
      const putIds = allBulkPuts.map((n: { id: string }) => n.id);
      expect(putIds).not.toContain('shared-z1');
      expect(putIds).toContain('shared-ok');
    });

    it('removes shared notes no longer in server response (revoked)', async () => {
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/share/notes/accepted') return Promise.resolve({ data: [] }); // nothing shared anymore
        return Promise.resolve({ data: [] });
      });

      let toArrayCallIndex = 0;
      mockDb.notes.toArray.mockImplementation(() => {
        toArrayCallIndex++;
        // Notes tx: 2 calls (dirty, allLocalSynced)
        // Shared tx: 1 call (localShared)
        if (toArrayCallIndex === 3) {
          return Promise.resolve([
            { id: 'was-shared', ownership: 'shared', syncStatus: 'synced' },
          ]);
        }
        return Promise.resolve([]);
      });

      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.notes.bulkDelete).toHaveBeenCalledWith(['was-shared']);
    });
  });

  // -----------------------------------------------------------------
  // Task Lists
  // -----------------------------------------------------------------
  describe('task lists', () => {
    it('pulls task lists with zombie prevention', async () => {
      const serverTaskLists = [
        {
          id: 'tl-1', title: 'Todo', userId: 'user-1', isTrashed: false,
          createdAt: '2026-01-01', updatedAt: '2026-01-01',
          items: [{ id: 'ti-1', taskListId: 'tl-1', text: 'Buy milk', isChecked: false, priority: 'LOW', position: 0, createdAt: '2026-01-01', updatedAt: '2026-01-01' }],
        },
        {
          id: 'tl-zombie', title: 'Zombie List', userId: 'user-1', isTrashed: false,
          createdAt: '2026-01-01', updatedAt: '2026-01-01',
          items: [],
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/tasklists') return Promise.resolve({ data: serverTaskLists });
        return Promise.resolve({ data: [] });
      });

      // No dirty task lists
      mockDb.taskLists.toArray.mockResolvedValue([]);

      // syncQueue: pending DELETE for tl-zombie
      mockDb.syncQueue.toArray.mockResolvedValue([
        { id: 10, type: 'DELETE', entity: 'TASK_LIST', entityId: 'tl-zombie', userId: 'user-1', createdAt: Date.now() },
      ]);

      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      // tl-zombie should be filtered out by zombie prevention
      const taskListsBulkPut = mockDb.taskLists.bulkPut.mock.calls[0]?.[0];
      if (taskListsBulkPut) {
        const ids = taskListsBulkPut.map((tl: { id: string }) => tl.id);
        expect(ids).toContain('tl-1');
        expect(ids).not.toContain('tl-zombie');
      }
    });

    it('syncs task items for each pulled task list', async () => {
      const serverTaskLists = [
        {
          id: 'tl-1', title: 'Shopping', userId: 'user-1', isTrashed: false,
          createdAt: '2026-01-01', updatedAt: '2026-01-01',
          items: [
            { id: 'ti-1', taskListId: 'tl-1', text: 'Eggs', isChecked: false, priority: 'LOW', position: 0, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
            { id: 'ti-2', taskListId: 'tl-1', text: 'Bread', isChecked: true, priority: 'MEDIUM', position: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
          ],
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/tasklists') return Promise.resolve({ data: serverTaskLists });
        return Promise.resolve({ data: [] });
      });

      mockDb.taskLists.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.taskItems.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'ti-1', text: 'Eggs', syncStatus: 'synced' }),
          expect.objectContaining({ id: 'ti-2', text: 'Bread', syncStatus: 'synced' }),
        ]),
      );
    });
  });

  // -----------------------------------------------------------------
  // Kanban Boards
  // -----------------------------------------------------------------
  describe('kanban boards', () => {
    it('pulls kanban boards and their details (columns + cards)', async () => {
      const boardsList = [
        {
          id: 'kb-1', title: 'Project Board', description: null, coverImage: null,
          avatarUrl: null, ownerId: 'user-1', columnCount: 1, cardCount: 1,
          ownership: 'owned' as const, createdAt: '2026-01-01', updatedAt: '2026-01-01',
        },
      ];

      const boardDetail = {
        id: 'kb-1', title: 'Project Board', description: null, coverImage: null,
        avatarUrl: null, ownerId: 'user-1',
        columns: [
          {
            id: 'col-1', title: 'Todo', position: 0, boardId: 'kb-1', isCompleted: false,
            cards: [
              {
                id: 'card-1', title: 'Task A', description: null, position: 0,
                columnId: 'col-1', assigneeId: null, assignee: null, dueDate: null,
                priority: null, noteId: null, noteLinkedById: null, note: null,
                commentCount: 0, createdAt: '2026-01-01', updatedAt: '2026-01-01',
              },
            ],
          },
        ],
        createdAt: '2026-01-01', updatedAt: '2026-01-01',
      };

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') return Promise.resolve({ data: boardsList });
        if (url === '/kanban/boards/kb-1') return Promise.resolve({ data: boardDetail });
        return Promise.resolve({ data: [] });
      });

      mockDb.kanbanBoards.toArray.mockResolvedValue([]);
      mockDb.kanbanColumns.toArray.mockResolvedValue([]);
      mockDb.kanbanCards.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      // Board should be stored
      expect(mockDb.kanbanBoards.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'kb-1', syncStatus: 'synced' }),
        ]),
      );

      // Column should be stored
      expect(mockDb.kanbanColumns.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'col-1', title: 'Todo', boardId: 'kb-1', syncStatus: 'synced' }),
        ]),
      );

      // Card should be stored
      expect(mockDb.kanbanCards.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'card-1', title: 'Task A', boardId: 'kb-1', syncStatus: 'synced' }),
        ]),
      );
    });

    it('stamps viewerId on every board row it writes (list scoping)', async () => {
      const boardsList = [
        {
          id: 'kb-owned', title: 'Mine', description: null, coverImage: null,
          avatarUrl: null, ownerId: 'user-1', columnCount: 0, cardCount: 0,
          ownership: 'owned' as const, createdAt: '2026-01-01', updatedAt: '2026-01-01',
        },
        {
          id: 'kb-shared', title: 'Theirs', description: null, coverImage: null,
          avatarUrl: null, ownerId: 'user-2', columnCount: 0, cardCount: 0,
          ownership: 'shared' as const, permission: 'WRITE' as const,
          createdAt: '2026-01-01', updatedAt: '2026-01-01',
        },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') return Promise.resolve({ data: boardsList });
        if (url === '/kanban/boards/kb-owned') return Promise.resolve({ data: { id: 'kb-owned', columns: [] } });
        if (url === '/kanban/boards/kb-shared') return Promise.resolve({ data: { id: 'kb-shared', columns: [] } });
        return Promise.resolve({ data: [] });
      });

      mockDb.kanbanBoards.toArray.mockResolvedValue([]);
      mockDb.kanbanColumns.toArray.mockResolvedValue([]);
      mockDb.kanbanCards.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      await syncPull();

      // Kanban 3.6: /kanban/boards is the only write site for owned AND shared rows.
      expect(mockDb.kanbanBoards.bulkPut).toHaveBeenCalledTimes(1);
      expect(mockDb.kanbanBoards.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'kb-owned', viewerId: 'user-1' }),
          expect.objectContaining({ id: 'kb-shared', viewerId: 'user-1', ownership: 'shared', permission: 'WRITE' }),
        ]),
      );
    });

    // Fix round 1 finding 2: a board pruned here while a tab already has it
    // open must still get its query invalidated — useSync does that off
    // syncPull's return value, so the return value has to actually carry the
    // ids syncPull deletes, not just the bulkDelete calls.
    it('returns the ids of boards it prunes (owned and shared) for cache invalidation', async () => {
      mockApi.get.mockImplementation((url: string) => {
        // Nothing owned and nothing shared-ACCEPTED on the server anymore.
        if (url === '/kanban/boards') return Promise.resolve({ data: [] });
        return Promise.resolve({ data: [] });
      });

      mockDb.kanbanColumns.toArray.mockResolvedValue([]);
      mockDb.kanbanCards.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      // Three sequential db.kanbanBoards.toArray() calls in the kanban block, in
      // this order: dirtyBoards, allLocalSyncedBoards (owned prune candidates),
      // localSharedBoards (shared prune candidates).
      mockDb.kanbanBoards.toArray
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: 'kb-gone-owned', ownership: 'owned', ownerId: 'user-1', syncStatus: 'synced' },
        ])
        .mockResolvedValueOnce([
          { id: 'kb-gone-shared', ownership: 'shared', viewerId: 'user-1', syncStatus: 'synced' },
        ]);

      const prunedIds = await syncPull();

      expect(mockDb.kanbanBoards.bulkDelete).toHaveBeenCalledWith(['kb-gone-owned', 'kb-gone-shared']);
      expect(prunedIds).toEqual(['kb-gone-owned', 'kb-gone-shared']);
    });
  });

  // -----------------------------------------------------------------
  // Kanban 5.2: the detail fetch per board is skipped while the list's
  // contentVersion hasn't moved. The skip memory lives in the module for
  // the whole file, so every test uses its own board id.
  // -----------------------------------------------------------------
  describe('kanban board details gate', () => {
    const listItem = (id: string, contentVersion: string, columnCount = 1) => ({
      id, title: id, description: null, coverImage: null, avatarUrl: null, ownerId: 'user-1',
      columnCount, cardCount: 0, ownership: 'owned' as const, contentVersion,
      createdAt: '2026-01-01', updatedAt: '2026-01-01',
    });
    const detail = (id: string) => ({
      id, columns: [{ id: `${id}-col`, title: 'Todo', position: 0, isCompleted: false, cards: [] }],
    });
    const serve = (boards: ReturnType<typeof listItem>[], failDetail = false) => {
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') return Promise.resolve({ data: boards });
        const id = url.startsWith('/kanban/boards/') ? url.split('/').pop()! : null;
        if (id) return failDetail ? Promise.reject(new Error('boom')) : Promise.resolve({ data: detail(id) });
        return Promise.resolve({ data: [] });
      });
    };
    const detailCalls = (id: string) =>
      mockApi.get.mock.calls.filter((c: unknown[]) => c[0] === `/kanban/boards/${id}`).length;

    beforeEach(() => {
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);
      // The board's columns are in Dexie, as many as the server lists.
      mockDb.kanbanColumns.count.mockResolvedValue(1);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('skips GET /kanban/boards/:id when the contentVersion is unchanged', async () => {
      serve([listItem('kb-g1', 'v1')]);
      await syncPull();
      await syncPull();

      expect(detailCalls('kb-g1')).toBe(1);
    });

    it('fetches again when the contentVersion changes', async () => {
      serve([listItem('kb-g2', 'v1')]);
      await syncPull();
      serve([listItem('kb-g2', 'v2')]);
      await syncPull();

      expect(detailCalls('kb-g2')).toBe(2);
    });

    it('fetches again when the local columns do not match (Dexie cleared)', async () => {
      serve([listItem('kb-g3', 'v1')]);
      await syncPull();
      mockDb.kanbanColumns.count.mockResolvedValue(0);
      await syncPull();

      expect(detailCalls('kb-g3')).toBe(2);
    });

    it('retries a board whose previous detail pull failed', async () => {
      serve([listItem('kb-g4', 'v1')], true);
      await syncPull();
      serve([listItem('kb-g4', 'v1')]);
      await syncPull();

      expect(detailCalls('kb-g4')).toBe(2);
    });

    it('refreshes anyway after 10 minutes', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      serve([listItem('kb-g5', 'v1')]);
      await syncPull();
      now.mockReturnValue(1_000_000 + 10 * 60 * 1000);
      await syncPull();

      expect(detailCalls('kb-g5')).toBe(2);
    });

    it('always fetches boards without a contentVersion (older server)', async () => {
      const { contentVersion: _omit, ...legacy } = listItem('kb-g6', 'v1');
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') return Promise.resolve({ data: [legacy] });
        if (url === '/kanban/boards/kb-g6') return Promise.resolve({ data: detail('kb-g6') });
        return Promise.resolve({ data: [] });
      });
      await syncPull();
      await syncPull();

      expect(detailCalls('kb-g6')).toBe(2);
    });
  });

  // -----------------------------------------------------------------
  // Shared kanban boards — kanban 3.6. They come from /kanban/boards
  // (ownership: 'shared') like the owned ones; the separate
  // '/share/kanbans/accepted' pull is gone and its prune lives in the
  // main block, scoped to rows stamped for this viewer.
  // -----------------------------------------------------------------
  describe('shared kanban boards', () => {
    const sharedRow = (id: string, extra: Record<string, unknown> = {}) => ({
      id, ownership: 'shared' as const, ownerId: 'user-2', viewerId: 'user-1',
      syncStatus: 'synced' as const, title: id, ...extra,
    });
    const sharedListItem = (id: string) => ({
      id, title: id, description: null, coverImage: null, avatarUrl: null, ownerId: 'user-2',
      columnCount: 0, cardCount: 0, ownership: 'shared' as const, permission: 'READ' as const,
      createdAt: '2026-01-01', updatedAt: '2026-01-01',
    });

    beforeEach(() => {
      mockDb.kanbanColumns.toArray.mockResolvedValue([]);
      mockDb.kanbanCards.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);
    });

    it('no longer calls /share/kanbans/accepted', async () => {
      mockApi.get.mockResolvedValue({ data: [] });
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      await syncPull();

      expect(mockApi.get).toHaveBeenCalledWith('/kanban/boards');
      expect(mockApi.get).not.toHaveBeenCalledWith('/share/kanbans/accepted');
    });

    it('prunes a shared board whose share was revoked, cascading to columns and cards', async () => {
      mockApi.get.mockResolvedValue({ data: [] }); // the share is gone from /kanban/boards
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      // dirtyBoards, owned candidates, shared candidates
      mockDb.kanbanBoards.toArray
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([sharedRow('kb-revoked')]);

      const prunedIds = await syncPull();

      expect(mockDb.kanbanBoards.bulkDelete).toHaveBeenCalledWith(['kb-revoked']);
      expect(mockDb.kanbanCards.where).toHaveBeenCalledWith('boardId');
      expect(mockDb.kanbanCards.equals).toHaveBeenCalledWith('kb-revoked');
      expect(prunedIds).toEqual(['kb-revoked']);
    });

    it('prunes a revoked shared board even when it has local edits', async () => {
      const dirty = sharedRow('kb-revoked-dirty', { syncStatus: 'updated' });
      mockApi.get.mockResolvedValue({ data: [] });
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.kanbanBoards.toArray
        .mockResolvedValueOnce([dirty])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([dirty]);

      const prunedIds = await syncPull();

      expect(prunedIds).toEqual(['kb-revoked-dirty']);
    });

    it('does not prune a locally-dirty shared board that the server still returns', async () => {
      const dirty = sharedRow('kb-shared-dirty', { syncStatus: 'updated', title: 'Local Edit' });
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') return Promise.resolve({ data: [sharedListItem('kb-shared-dirty')] });
        if (url === '/kanban/boards/kb-shared-dirty') return Promise.resolve({ data: { id: 'kb-shared-dirty', columns: [] } });
        return Promise.resolve({ data: [] });
      });
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.kanbanBoards.toArray
        .mockResolvedValueOnce([dirty])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([dirty]);

      const prunedIds = await syncPull();

      expect(mockDb.kanbanBoards.bulkDelete).not.toHaveBeenCalled();
      expect(prunedIds).toEqual([]);
      // ...and the local edit is not overwritten by the server copy.
      expect(mockDb.kanbanBoards.bulkPut).not.toHaveBeenCalled();
    });

    it("never prunes another account's shared rows (or unstamped pre-upgrade rows)", async () => {
      mockApi.get.mockResolvedValue({ data: [] });
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.kanbanBoards.toArray
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          sharedRow('kb-other-account', { viewerId: 'user-9' }),
          sharedRow('kb-pre-upgrade', { viewerId: undefined }),
          sharedRow('kb-mine'),
        ]);

      const prunedIds = await syncPull();

      expect(mockDb.kanbanBoards.bulkDelete).toHaveBeenCalledWith(['kb-mine']);
      expect(prunedIds).toEqual(['kb-mine']);
    });

    it('prevents zombie resurrection for a shared board with a pending DELETE', async () => {
      mockDb.syncQueue.toArray.mockResolvedValue([{
        id: 906, type: 'DELETE' as const, entity: 'KANBAN_BOARD' as const, entityId: 'kb-shared-z1',
        userId: 'user-1', data: {}, createdAt: Date.now(),
      }]);
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/kanban/boards') {
          return Promise.resolve({ data: [sharedListItem('kb-shared-z1'), sharedListItem('kb-shared-ok')] });
        }
        if (url.startsWith('/kanban/boards/')) return Promise.resolve({ data: { id: url.split('/').pop(), columns: [] } });
        return Promise.resolve({ data: [] });
      });

      await syncPull();

      const putIds = mockDb.kanbanBoards.bulkPut.mock.calls.flatMap(
        (c: unknown[]) => (c[0] as { id: string }[]).map(b => b.id),
      );
      expect(putIds).not.toContain('kb-shared-z1');
      expect(putIds).toContain('kb-shared-ok');
    });
  });

  // -----------------------------------------------------------------
  // Tags
  // -----------------------------------------------------------------
  describe('tags', () => {
    it('pulls tags from server and stores in Dexie', async () => {
      const serverTags = [
        { id: 'tag-1', name: 'urgent', userId: 'user-1' },
        { id: 'tag-2', name: 'work', userId: 'user-1' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/tags') return Promise.resolve({ data: serverTags });
        return Promise.resolve({ data: [] });
      });

      mockDb.tags.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      await syncPull();

      expect(mockDb.tags.bulkPut).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ id: 'tag-1', name: 'urgent', syncStatus: 'synced' }),
          expect.objectContaining({ id: 'tag-2', name: 'work', syncStatus: 'synced' }),
        ]),
      );
    });

    it('prevents zombie resurrection for deleted tags', async () => {
      const serverTags = [
        { id: 'tag-zombie', name: 'zombie', userId: 'user-1' },
        { id: 'tag-alive', name: 'alive', userId: 'user-1' },
      ];

      mockApi.get.mockImplementation((url: string) => {
        if (url === '/tags') return Promise.resolve({ data: serverTags });
        return Promise.resolve({ data: [] });
      });

      // No dirty tags
      mockDb.tags.toArray.mockResolvedValue([]);
      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      // syncQueue has a pending DELETE for tag-zombie
      mockDb.syncQueue.toArray.mockResolvedValue([
        { id: 101, type: 'DELETE', entity: 'TAG', entityId: 'tag-zombie', userId: 'user-1', createdAt: Date.now() },
      ]);

      await syncPull();

      // tag-zombie should NOT be in the bulkPut call
      const bulkPutCall = mockDb.tags.bulkPut.mock.calls[0]?.[0];
      expect(bulkPutCall).toBeDefined();
      const ids = bulkPutCall.map((t: { id: string }) => t.id);
      expect(ids).not.toContain('tag-zombie');
      expect(ids).toContain('tag-alive');
    });
  });

  // -----------------------------------------------------------------
  // Error handling
  // -----------------------------------------------------------------
  describe('error handling', () => {
    it('handles API errors gracefully without crashing', async () => {
      mockApi.get.mockRejectedValue(new Error('Network error'));

      // Should not throw. Fix round 1: syncPull now always resolves an array
      // (the ids it pruned, possibly none) instead of undefined.
      await expect(syncPull()).resolves.toEqual([]);
    });

    it('continues pulling other entities when shared notes fail', async () => {
      mockApi.get.mockImplementation((url: string) => {
        if (url === '/notebooks') return Promise.resolve({ data: [] });
        if (url === '/tags') return Promise.resolve({ data: [] });
        if (url === '/notes?includeTrashed=true&all=1') return Promise.resolve({ data: [] });
        if (url === '/share/notes/accepted') return Promise.reject(new Error('403'));
        if (url === '/tasklists') return Promise.resolve({ data: [] });
        if (url === '/share/tasklists/accepted') return Promise.resolve({ data: [] });
        if (url === '/kanban/boards') return Promise.resolve({ data: [] });
        return Promise.resolve({ data: [] });
      });

      mockDb.notes.toArray.mockResolvedValue([]);
      mockDb.syncQueue.toArray.mockResolvedValue([]);
      mockDb.notes.bulkGet.mockResolvedValue([]);

      // Should not throw
      await expect(syncPull()).resolves.toEqual([]);

      // Other endpoints were still called
      expect(mockApi.get).toHaveBeenCalledWith('/notebooks');
      expect(mockApi.get).toHaveBeenCalledWith('/tags');
      expect(mockApi.get).toHaveBeenCalledWith('/notes?includeTrashed=true&all=1');
    });

    // Kanban 3.7: notebooks, tags and notes used to share the outer try, so one
    // failing endpoint skipped the rest of the pull — kanban prune included.
    it.each(['/notebooks', '/tags', '/notes?includeTrashed=true&all=1'])(
      'still reaches every other section and the kanban prune when %s throws',
      async (failing) => {
        mockApi.get.mockImplementation((url: string) =>
          url === failing ? Promise.reject(new Error('boom')) : Promise.resolve({ data: [] }),
        );

        mockDb.notes.toArray.mockResolvedValue([]);
        mockDb.syncQueue.toArray.mockResolvedValue([]);
        mockDb.notes.bulkGet.mockResolvedValue([]);

        await expect(syncPull()).resolves.toEqual([]);

        for (const url of [
          '/notebooks',
          '/tags',
          '/notes?includeTrashed=true&all=1',
          '/share/notes/accepted',
          '/tasklists',
          '/kanban/boards',
        ]) {
          expect(mockApi.get).toHaveBeenCalledWith(url);
        }
      },
    );
  });
});

// ===================================================================
// syncPush
// ===================================================================
describe('syncPush', () => {
  // -----------------------------------------------------------------
  // NOTE entity push
  // -----------------------------------------------------------------
  describe('note push', () => {
    it('pushes CREATE note to API', async () => {
      const queueItem = {
        id: 1, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-new',
        userId: 'user-1', data: { id: 'note-new', title: 'New Note', notebookId: 'nb-1', content: '<p>Hi</p>' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.notes.get.mockResolvedValue({
        id: 'note-new', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/notes', expect.objectContaining({
        id: 'note-new', title: 'New Note', notebookId: 'nb-1',
      }));
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1);
    });

    it('pushes UPDATE note to API', async () => {
      const queueItem = {
        id: 2, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { title: 'Updated Title' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.notes.get.mockResolvedValue({
        id: 'note-1', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/notes/note-1', { title: 'Updated Title' });
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(2);
    });

    describe('contentDeferred (note open in a live collab session)', () => {
      const deferredItem = (data: Record<string, unknown> = { content: '<p>device</p>' }) => ({
        id: 20, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-live',
        userId: 'user-1', data, createdAt: 1_000_000,
      });

      // G6: handleContentDeferred is fire-and-forget (void) in the push loop, so let its promises settle.
      const flush = () => new Promise<void>((r) => setTimeout(r, 0));

      const setup = (item: ReturnType<typeof deferredItem>, putData: unknown = { contentDeferred: true }) => {
        mockDb.syncQueue.toArray.mockResolvedValue([item]);
        mockApi.put.mockResolvedValue({ data: putData });
        mockDb.syncQueue.count.mockResolvedValue(0);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>device</p>', updatedAt: new Date(item.createdAt - 1000).toISOString(),
        });
      };

      it('toasts, invalidates the detail query and aligns Dexie to the server content', async () => {
        setup(deferredItem());
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockApi.get).toHaveBeenCalledWith('/notes/note-live');
        expect(mockToast).toHaveBeenCalledWith('sync.contentDeferred', expect.objectContaining({ id: 'content-deferred-note-live' }));
        expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['note', 'note-live'] });
        expect(mockDb.notes.update).toHaveBeenCalledWith('note-live', expect.objectContaining({
          content: '<p>server</p>', syncStatus: 'synced',
        }));
        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(20);
      });

      // K3: syncPull overwrites local.updatedAt with the server's, so updatedAt is not a reliable "edited since"
      // signal. Only same-content-as-pushed + empty queue decide.
      it('K3: realigns even if updatedAt moved (pull) when content equals the pushed one and the queue is empty', async () => {
        const item = deferredItem();
        setup(item);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>device</p>', updatedAt: new Date(item.createdAt + 5000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockDb.notes.update).toHaveBeenCalledWith('note-live', expect.objectContaining({
          content: '<p>server</p>', syncStatus: 'synced',
        }));
      });

      it('G6: leaves Dexie untouched when local content differs from the pushed content (even if updatedAt is old)', async () => {
        const item = deferredItem({ content: '<p>device</p>' });
        setup(item);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>other</p>', updatedAt: new Date(item.createdAt - 1000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockApi.get).toHaveBeenCalled();
        expect(mockDb.notes.update).not.toHaveBeenCalledWith('note-live', expect.objectContaining({ content: '<p>server</p>' }));
      });

      it('leaves Dexie untouched when another item is still queued for the note', async () => {
        setup(deferredItem());
        mockDb.syncQueue.count.mockResolvedValue(1);
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockDb.notes.update).not.toHaveBeenCalledWith('note-live', expect.objectContaining({ content: '<p>server</p>' }));
      });

      it('does not throw and still removes the item when the GET fails', async () => {
        setup(deferredItem());
        mockApi.get.mockRejectedValue(new Error('offline'));

        await expect(syncPush()).resolves.not.toThrow();
        await flush();

        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(20);
      });

      it('trash (1): Dexie not trashed + only a queued item with isTrashed -> no toast', async () => {
        const content = deferredItem({ title: 'T', content: '<p>x</p>' });
        const trash = { ...deferredItem({ isTrashed: true }), id: 21, createdAt: 1_000_001 };
        setup(content);
        mockDb.syncQueue.toArray.mockResolvedValue([content, trash]);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>x</p>', isTrashed: false, updatedAt: new Date(content.createdAt - 1000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockToast).not.toHaveBeenCalledWith('sync.contentDeferred', expect.anything());
      });

      it('trash (2): the item itself carries isTrashed -> no toast', async () => {
        const item = deferredItem({ content: '<p>x</p>', isTrashed: true });
        setup(item);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>x</p>', isTrashed: false, updatedAt: new Date(item.createdAt - 1000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockToast).not.toHaveBeenCalledWith('sync.contentDeferred', expect.anything());
      });

      it('trash (3): Dexie trashed -> no toast', async () => {
        const item = deferredItem({ title: 'T', content: '<p>x</p>' });
        setup(item);
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>x</p>', isTrashed: true, updatedAt: new Date(item.createdAt - 1000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockToast).not.toHaveBeenCalledWith('sync.contentDeferred', expect.anything());
      });

      it('toasts when Dexie is not trashed and no trash item is queued', async () => {
        setup(deferredItem({ title: 'T', content: '<p>x</p>' }));
        mockDb.notes.get.mockResolvedValue({
          id: 'note-live', content: '<p>x</p>', isTrashed: false, updatedAt: new Date(1_000_000 - 1000).toISOString(),
        });
        mockApi.get.mockResolvedValue({ data: { id: 'note-live', content: '<p>server</p>' } });

        await syncPush();
        await flush();

        expect(mockToast).toHaveBeenCalledWith('sync.contentDeferred', expect.objectContaining({ id: 'content-deferred-note-live' }));
      });

      it('does nothing extra when the response has no contentDeferred flag', async () => {
        setup(deferredItem(), {});

        await syncPush();

        expect(mockApi.get).not.toHaveBeenCalled();
        expect(mockToast).not.toHaveBeenCalled();
        expect(mockQueryClient.invalidateQueries).not.toHaveBeenCalled();
      });
    });

    it('pushes DELETE note to API', async () => {
      const queueItem = {
        id: 3, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-del',
        userId: 'user-1', data: {},
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.delete.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.delete).toHaveBeenCalledWith('/notes/note-del');
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(3);
    });

    it('skips shared notes — removes from queue without API call', async () => {
      const queueItem = {
        id: 4, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'shared-note',
        userId: 'user-1', data: { title: 'Edit' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      // The local note is shared
      mockDb.notes.get.mockResolvedValue({ id: 'shared-note', ownership: 'shared' });

      const result = await syncPush();

      // Should NOT call any API method
      expect(mockApi.post).not.toHaveBeenCalled();
      expect(mockApi.put).not.toHaveBeenCalled();
      expect(mockApi.delete).not.toHaveBeenCalled();
      // Should remove from queue
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(4);
      // Task 5: dropping a shared item is NOT a server change — must not
      // trigger useSync's kanban invalidation.
      expect(result).toBe(false);
    });
  });

  // -----------------------------------------------------------------
  // NOTE updates that reference a notebook or tags (follow-up of P3/P4)
  // -----------------------------------------------------------------
  // updateNote now 404s on a notebook the user does not own (P3). Two ways a
  // legitimate offline edit could reach that 404 and be silently dropped with
  // the local note left pointing at the wrong notebook:
  //  - the notebook/tag it references was created offline and its CREATE is
  //    still queued (backoff or failed) → the update must wait for it;
  //  - the notebook was deleted on another device → the update is dropped, and
  //    the local note must be put back where the server has it.
  describe('note references', () => {
    const noteMove = (id: number, notebookId: string) => ({
      id, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
      userId: 'user-1', data: { notebookId }, createdAt: 2000,
    });

    /** Makes syncQueue.filter(fn).count() evaluate fn over `items`, like Dexie would. */
    const queueHolds = (items: unknown[]) => {
      mockDb.syncQueue.count.mockImplementation(async () =>
        items.filter((i) => mockDb.syncQueue._filterFn(i)).length);
    };

    it('defers a note move while the target notebook CREATE is still queued (pending)', async () => {
      const nbCreate = {
        id: 1, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-new',
        userId: 'user-1', data: { id: 'nb-new', name: 'New' }, createdAt: 1000, status: 'pending' as const,
      };
      const move = noteMove(2, 'nb-new');
      const content = {
        id: 3, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { content: '<p>x</p>' }, createdAt: 3000,
      };
      mockDb.syncQueue.toArray.mockResolvedValue([nbCreate, move, content]);
      queueHolds([nbCreate, move, content]);
      mockApi.post.mockRejectedValue(Object.assign(new Error('srv'), { response: { status: 500 } }));

      await syncPush();

      // J1: the move waits for its reference and the later item of the same note waits behind it.
      expect(mockApi.put).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(2);
      expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(2, expect.anything());
    });

    // K1: a FAILED notebook/tag CREATE is terminal (waits for a manual retry): it must not hold the note
    // hostage. The move goes out, takes the 404/400 and the existing revert fires.
    it('K1: a failed notebook CREATE does not block the note updates / delete', async () => {
      const nbCreate = {
        id: 1, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-new',
        userId: 'user-1', data: { id: 'nb-new', name: 'New' }, createdAt: 1000, status: 'failed' as const,
      };
      const move = noteMove(2, 'nb-new');
      const content = {
        id: 3, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { content: '<p>x</p>' }, createdAt: 3000,
      };
      const del = {
        id: 4, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: {}, createdAt: 4000,
      };
      mockDb.syncQueue.toArray.mockResolvedValue([nbCreate, move, content, del]);
      queueHolds([nbCreate, move, content, del]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockApi.delete.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/notes/note-1', { notebookId: 'nb-new' });
      expect(mockApi.put).toHaveBeenCalledWith('/notes/note-1', { content: '<p>x</p>' });
      expect(mockApi.delete).toHaveBeenCalledWith('/notes/note-1');
    });

    // 1.13.3 L6: a failed notebook CREATE keeps a NOTE CREATE local (else it lands in another notebook).
    it('L6: a NOTE CREATE waits for a FAILED notebook CREATE (no POST /notes)', async () => {
      const nbCreate = {
        id: 1, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-new',
        userId: 'user-1', data: { id: 'nb-new', name: 'New' }, createdAt: 1000, status: 'failed' as const,
      };
      const noteCreate = {
        id: 2, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { id: 'note-1', title: 'T', content: '', notebookId: 'nb-new' }, createdAt: 2000,
      };
      // S3: the note must still exist in Dexie for the CREATE to be held
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', notebookId: 'nb-new', ownership: 'owned' });
      mockDb.syncQueue.toArray.mockResolvedValue([nbCreate, noteCreate]);
      queueHolds([nbCreate, noteCreate]);
      mockApi.post.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.post).not.toHaveBeenCalledWith('/notes', expect.anything());
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(2);
    });

    // S3: a NOTE CREATE whose Dexie row is gone (note deleted locally) has nothing to protect: it must not
    // wait for the failed notebook CREATE, otherwise it also holds back the DELETE of the same note.
    it('S3: NOTE CREATE with no Dexie row does not wait for a failed notebook CREATE; DELETE goes out', async () => {
      const nbCreate = {
        id: 1, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-new',
        userId: 'user-1', data: { id: 'nb-new', name: 'New' }, createdAt: 1000, status: 'failed' as const,
      };
      const noteCreate = {
        id: 2, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { id: 'note-1', title: 'T', content: '', notebookId: 'nb-new' }, createdAt: 2000,
      };
      const trash = {
        id: 3, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { isTrashed: true }, createdAt: 3000,
      };
      const del = {
        id: 4, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: {}, createdAt: 4000,
      };
      mockDb.notes.get.mockResolvedValue(undefined);
      mockDb.syncQueue.toArray.mockResolvedValue([nbCreate, noteCreate, trash, del]);
      queueHolds([nbCreate, noteCreate, trash, del]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockApi.put.mockResolvedValue({ data: {} });
      mockApi.delete.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.delete).toHaveBeenCalledWith('/notes/note-1');
      for (const id of [2, 3, 4]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
    });

    it('defers a tag update while one of its tag CREATEs is still queued (pending)', async () => {
      const tagCreate = {
        id: 1, type: 'CREATE' as const, entity: 'TAG' as const, entityId: 'tag-new',
        userId: 'user-1', data: { id: 'tag-new', name: 'new' }, createdAt: 1000, status: 'pending' as const,
      };
      const tagUpdate = {
        id: 2, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1', userId: 'user-1',
        data: { tags: [{ tag: { id: 'tag-old', name: 'old' } }, { tag: { id: 'tag-new', name: 'new' } }] },
        createdAt: 2000,
      };
      mockDb.syncQueue.toArray.mockResolvedValue([tagCreate, tagUpdate]);
      queueHolds([tagCreate, tagUpdate]);
      mockApi.post.mockRejectedValue(Object.assign(new Error('srv'), { response: { status: 500 } }));

      await syncPush();

      expect(mockApi.put).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(2);
    });

    it('K1: a failed tag CREATE does not block the note updates / delete', async () => {
      const tagCreate = {
        id: 1, type: 'CREATE' as const, entity: 'TAG' as const, entityId: 'tag-new',
        userId: 'user-1', data: { id: 'tag-new', name: 'new' }, createdAt: 1000, status: 'failed' as const,
      };
      const tagUpdate = {
        id: 2, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1', userId: 'user-1',
        data: { tags: [{ tag: { id: 'tag-new', name: 'new' } }] }, createdAt: 2000,
      };
      const content = {
        id: 3, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { content: '<p>x</p>' }, createdAt: 3000,
      };
      const del = {
        id: 4, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: {}, createdAt: 4000,
      };
      mockDb.syncQueue.toArray.mockResolvedValue([tagCreate, tagUpdate, content, del]);
      queueHolds([tagCreate, tagUpdate, content, del]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockApi.delete.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledTimes(2);
      expect(mockApi.delete).toHaveBeenCalledWith('/notes/note-1');
    });

    it('pushes the note move once nothing it references is queued', async () => {
      const move = noteMove(2, 'nb-existing');
      mockDb.syncQueue.toArray.mockResolvedValue([move]);
      queueHolds([]);
      mockApi.put.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/notes/note-1', { notebookId: 'nb-existing' });
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(2);
    });

    it('puts the local note back in the server notebook when the move is rejected', async () => {
      const move = noteMove(2, 'nb-deleted');
      mockDb.syncQueue.toArray.mockResolvedValue([move]);
      queueHolds([]);
      mockApi.put.mockRejectedValue({ response: { status: 404, data: { message: 'errors.notebooks.notFound' } } });
      mockApi.get.mockResolvedValue({ data: { id: 'note-1', notebookId: 'nb-server' } });
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', notebookId: 'nb-deleted', updatedAt: new Date(1500).toISOString() });

      await syncPush();

      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(2);
      expect(mockApi.get).toHaveBeenCalledWith('/notes/note-1');
      expect(mockDb.notes.update).toHaveBeenCalledWith('note-1', { notebookId: 'nb-server', syncStatus: 'synced' });
      expect(mockToast.error).toHaveBeenCalledWith('sync.noteMoveReverted');
    });

    it('restores only the notebook, keeping the note dirty, when other edits are still queued', async () => {
      const move = noteMove(2, 'nb-deleted');
      const titleEdit = {
        id: 3, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { title: 'Still mine' }, createdAt: 3000,
      };
      mockDb.syncQueue.toArray.mockResolvedValue([move, titleEdit]);
      queueHolds([titleEdit]);
      mockApi.put.mockImplementation(async (_url: string, data: Record<string, unknown>) => {
        if ('notebookId' in data) throw { response: { status: 404, data: { message: 'errors.notebooks.notFound' } } };
        return { data: {} };
      });
      mockApi.get.mockResolvedValue({ data: { id: 'note-1', notebookId: 'nb-server' } });
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', notebookId: 'nb-deleted', updatedAt: new Date(3000).toISOString() });

      await syncPush();

      expect(mockDb.notes.update).toHaveBeenCalledWith('note-1', { notebookId: 'nb-server' });
      expect(mockDb.notes.update).not.toHaveBeenCalledWith('note-1', expect.objectContaining({ notebookId: 'nb-server', syncStatus: 'synced' }));
    });

    it('does not reconcile when the 404 is for the note itself', async () => {
      const move = noteMove(2, 'nb-1');
      mockDb.syncQueue.toArray.mockResolvedValue([move]);
      queueHolds([]);
      mockApi.put.mockRejectedValue({ response: { status: 404, data: { message: 'errors.notes.notFound' } } });

      await syncPush();

      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(2);
      expect(mockApi.get).not.toHaveBeenCalled();
      expect(mockToast.error).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // NOTEBOOK entity push
  // -----------------------------------------------------------------
  describe('notebook push', () => {
    it('pushes CREATE notebook to API', async () => {
      const queueItem = {
        id: 10, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-new',
        userId: 'user-1', data: { id: 'nb-new', name: 'New Notebook' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.notebooks.get.mockResolvedValue({
        id: 'nb-new', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/notebooks', expect.objectContaining({ name: 'New Notebook' }));
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(10);
    });
  });

  // -----------------------------------------------------------------
  // TAG entity push
  // -----------------------------------------------------------------
  describe('tag push', () => {
    it('pushes CREATE tag to API and updates syncStatus', async () => {
      const queueItem = {
        id: 20, type: 'CREATE' as const, entity: 'TAG' as const, entityId: 'tag-new',
        userId: 'user-1', data: { id: 'tag-new', name: 'important' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/tags', expect.objectContaining({ name: 'important' }));
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(20);
      // Tags have no updatedAt, so syncStatus is updated unconditionally
      expect(mockDb.tags.update).toHaveBeenCalledWith('tag-new', { syncStatus: 'synced' });
    });
  });

  // -----------------------------------------------------------------
  // TASK_LIST entity push
  // -----------------------------------------------------------------
  describe('task list push', () => {
    it('pushes CREATE task list to API', async () => {
      const queueItem = {
        id: 30, type: 'CREATE' as const, entity: 'TASK_LIST' as const, entityId: 'tl-new',
        userId: 'user-1', data: { title: 'New List' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.taskLists.get.mockResolvedValue({
        id: 'tl-new', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/tasklists', expect.objectContaining({
        id: 'tl-new', title: 'New List',
      }));
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(30);
    });
  });

  // -----------------------------------------------------------------
  // TASK_ITEM entity push
  // -----------------------------------------------------------------
  describe('task item push', () => {
    it('pushes CREATE task item with correct URL', async () => {
      const queueItem = {
        id: 31, type: 'CREATE' as const, entity: 'TASK_ITEM' as const, entityId: 'ti-new',
        userId: 'user-1', data: { taskListId: 'tl-1', text: 'New item', isChecked: false },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.taskItems.get.mockResolvedValue({
        id: 'ti-new', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/tasklists/tl-1/items', expect.objectContaining({
        id: 'ti-new', text: 'New item',
      }));
    });
  });

  // -----------------------------------------------------------------
  // KANBAN entity push
  // -----------------------------------------------------------------
  describe('kanban push', () => {
    it('pushes CREATE kanban board to API', async () => {
      const queueItem = {
        id: 40, type: 'CREATE' as const, entity: 'KANBAN_BOARD' as const, entityId: 'kb-new',
        userId: 'user-1', data: { title: 'New Board' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.kanbanBoards.get.mockResolvedValue({ id: 'kb-new', ownership: 'owned', updatedAt: new Date(queueItem.createdAt - 1000).toISOString() });
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/kanban/boards', expect.objectContaining({
        id: 'kb-new', title: 'New Board',
      }));
    });

    it('marks a queue item failed immediately on 403 forbidden (no infinite silent retry)', async () => {
      const queueItem = {
        id: 99, type: 'DELETE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-forbidden',
        userId: 'user-1', data: {}, createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.delete.mockRejectedValue({ response: { status: 403 } });

      await syncPush();

      expect(mockApi.delete).toHaveBeenCalledWith('/kanban/cards/card-forbidden');
      // Permanent failure surfaced to the user (SyncStatusIndicator reads status:'failed'),
      // not silently retried for ~10 minutes and not dropped.
      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(99, expect.objectContaining({ status: 'failed' }));
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(99);
    });

    // Task 4 of the offline-first hardening pass: this used to skip ANY queued
    // item for a shared board and delete it without ever calling the API. The
    // backend explicitly authorizes this (assertBoardAccess(id, userId,
    // 'WRITE')) and the UI offers a rename to a WRITE collaborator — before
    // this branch the mutation never even reached Dexie (paused offline); once
    // LOCAL_FIRST let it land, this skip made it look like it saved, then the
    // next pull silently reverted it with no error, because the item was
    // deleted, not failed. An unauthorized case still fails loudly: a 403 is
    // already handled as terminal above.
    it('pushes an UPDATE for a shared kanban board (WRITE collaborator) instead of silently dropping it', async () => {
      const queueItem = {
        id: 41, type: 'UPDATE' as const, entity: 'KANBAN_BOARD' as const, entityId: 'kb-shared',
        userId: 'user-1', data: { title: 'Edit' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.kanbanBoards.get.mockResolvedValue({
        id: 'kb-shared', ownership: 'shared',
        updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });
      mockApi.put.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);

      const result = await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/kanban/boards/kb-shared', { title: 'Edit' });
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(41);
      expect(result).toBe(true);
    });

    it('pushes CREATE kanban column with board-based URL', async () => {
      const queueItem = {
        id: 50, type: 'CREATE' as const, entity: 'KANBAN_COLUMN' as const, entityId: 'col-new',
        userId: 'user-1', data: { boardId: 'kb-1', title: 'In Progress', position: 1 },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/kanban/boards/kb-1/columns', expect.objectContaining({
        id: 'col-new', title: 'In Progress',
      }));
    });

    it('pushes CREATE kanban card with column-based URL', async () => {
      const queueItem = {
        id: 60, type: 'CREATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-new',
        userId: 'user-1', data: { columnId: 'col-1', title: 'Fix bug' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-new', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledWith('/kanban/columns/col-1/cards', expect.objectContaining({
        id: 'card-new', title: 'Fix bug',
      }));
    });

    it('resolves the card CREATE columnId from Dexie after a real board-CREATE reconciliation round-trip', async () => {
      const baseTime = Date.now();
      const boardItem = {
        id: 61, type: 'CREATE' as const, entity: 'KANBAN_BOARD' as const, entityId: 'board-new',
        userId: 'user-1',
        data: { id: 'board-new', title: 'New Board', _localColumnIds: ['local-col-uuid'] },
        createdAt: baseTime,
      };
      // Queued while the board was still offline: this column id dies the moment
      // the board CREATE above round-trips and its reconciliation rewrites the
      // Dexie column ids.
      const cardItem = {
        id: 62, type: 'CREATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-orphan',
        userId: 'user-1',
        data: { id: 'card-orphan', columnId: 'local-col-uuid', title: 'Orphan' },
        createdAt: baseTime + 1000,
      };

      mockDb.syncQueue.toArray.mockResolvedValue([boardItem, cardItem]);
      mockDb.syncQueue.count.mockResolvedValue(0);

      // Board CREATE's response carries the server-generated column, driving the
      // REAL reconciliation loop in the KANBAN_BOARD/CREATE branch.
      mockApi.post.mockImplementation((url: string) => {
        if (url === '/kanban/boards') {
          return Promise.resolve({ data: { columns: [{ id: 'server-col-uuid', position: 0 }] } });
        }
        return Promise.resolve({ data: {} });
      });

      // Reconciliation looks up cards currently in the local column...
      mockDb.kanbanCards.toArray.mockResolvedValue([{ id: 'card-orphan', columnId: 'local-col-uuid' }]);
      // ...and the local column row it is about to replace with the server one.
      // Keyed because the same table mock answers both the pre- and post-
      // reconciliation lookups later in this same syncPush() run.
      mockDb.kanbanColumns.get.mockImplementation((id: string) => {
        if (id === 'local-col-uuid') {
          return Promise.resolve({ id: 'local-col-uuid', title: 'To Do', boardId: 'board-new', position: 0, isCompleted: false, syncStatus: 'created' });
        }
        if (id === 'server-col-uuid') {
          return Promise.resolve({ id: 'server-col-uuid', title: 'To Do', boardId: 'board-new', position: 0, isCompleted: false, syncStatus: 'synced' });
        }
        return Promise.resolve(null);
      });
      // The card CREATE branch's own Dexie read: what a real Dexie would show
      // after the reconciliation's db.kanbanCards.update() ran (asserted below).
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-orphan',
        columnId: 'server-col-uuid',
        updatedAt: new Date(baseTime - 1000).toISOString(),
      });

      await syncPush();

      // Pins that the reconciliation itself ran and repointed the card...
      expect(mockDb.kanbanCards.update).toHaveBeenCalledWith('card-orphan', { columnId: 'server-col-uuid' });
      expect(mockDb.kanbanColumns.put).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'server-col-uuid', syncStatus: 'synced' }),
      );
      // ...and that it ran BEFORE the card CREATE (board is item 1, card is item 2).
      expect(mockApi.post).toHaveBeenNthCalledWith(1, '/kanban/boards', expect.objectContaining({ id: 'board-new' }));
      expect(mockApi.post).toHaveBeenNthCalledWith(
        2,
        '/kanban/columns/server-col-uuid/cards',
        expect.objectContaining({ id: 'card-orphan', title: 'Orphan' }),
      );
    });

    it('falls back to the queued columnId for a card CREATE when the Dexie column is not yet synced (queue-order inversion)', async () => {
      const baseTime = Date.now();
      // Entirely ordinary offline sequence:
      // 1. Add a card to "To Do" (col-A, already synced).
      // 2. Add a new column "Blocked" (col-B, still local-only).
      // 3. Drag the card into "Blocked" — Dexie's card row now says col-B,
      //    even though col-B's own CREATE (item 2 below) has not reached the
      //    server yet. Item 1 (the card CREATE) is what we're pushing here,
      //    and it must NOT trust col-B just because Dexie already shows it.
      const cardCreateItem = {
        id: 63, type: 'CREATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-x',
        userId: 'user-1', data: { id: 'card-x', columnId: 'col-A', title: 'Task' },
        createdAt: baseTime,
      };
      const columnCreateItem = {
        id: 64, type: 'CREATE' as const, entity: 'KANBAN_COLUMN' as const, entityId: 'col-B',
        userId: 'user-1', data: { id: 'col-B', boardId: 'board-1', title: 'Blocked' },
        createdAt: baseTime + 1000,
      };
      const moveItem = {
        id: 65, type: 'UPDATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-x',
        userId: 'user-1', data: { columnId: 'col-B', position: 0 },
        createdAt: baseTime + 2000,
      };

      mockDb.syncQueue.toArray.mockResolvedValue([cardCreateItem, columnCreateItem, moveItem]);
      mockDb.syncQueue.count.mockResolvedValue(0);
      // Dexie already reflects the final local state (the move already happened
      // optimistically, offline, before any of this was pushed).
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-x', columnId: 'col-B', updatedAt: new Date(baseTime - 1000).toISOString(),
      });
      mockDb.kanbanColumns.get.mockResolvedValue({ id: 'col-B', title: 'Blocked', boardId: 'board-1', position: 1, isCompleted: false, syncStatus: 'created' });
      mockApi.post.mockResolvedValue({ data: {} });
      mockApi.put.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.post).toHaveBeenNthCalledWith(
        1,
        '/kanban/columns/col-A/cards',
        expect.objectContaining({ id: 'card-x', title: 'Task' }),
      );
    });

    it('resolves the card MOVE toColumnId from Dexie, not from the stale queued payload', async () => {
      const queueItem = {
        id: 66, type: 'UPDATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-move',
        userId: 'user-1',
        // Queued while the destination board was still offline: this column id
        // died when that board CREATE round-tripped and rewrote the Dexie ids.
        data: { columnId: 'local-col-uuid', position: 2 },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-move', columnId: 'server-col-uuid', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });
      mockDb.kanbanColumns.get.mockResolvedValue({ id: 'server-col-uuid', syncStatus: 'synced' });
      mockApi.put.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/kanban/cards/card-move/move', {
        toColumnId: 'server-col-uuid', position: 2,
      });
    });

    it('falls back to the queued toColumnId for a card MOVE when the Dexie column is not yet synced', async () => {
      const queueItem = {
        id: 67, type: 'UPDATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-move-2',
        userId: 'user-1', data: { columnId: 'col-A', position: 0 },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.syncQueue.count.mockResolvedValue(0);
      // Dexie already shows the card in the brand-new column (optimistic local
      // move), but that column's own CREATE has not round-tripped yet.
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-move-2', columnId: 'col-B', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });
      mockDb.kanbanColumns.get.mockResolvedValue({ id: 'col-B', syncStatus: 'created' });
      mockApi.put.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/kanban/cards/card-move-2/move', {
        toColumnId: 'col-A', position: 0,
      });
    });

    // Kanban 5.6: a bulk move's queued moves carry `silent` — they go out as
    // ?silent=true (the grouped bulk-move-notify announces them), with the
    // flag kept out of the body.
    it('sends a silent card MOVE as ?silent=true, without silent in the body', async () => {
      const queueItem = {
        id: 68, type: 'UPDATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-bulk',
        userId: 'user-1', data: { columnId: 'col-A', position: 3, silent: true },
        createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.kanbanCards.get.mockResolvedValue({
        id: 'card-bulk', columnId: 'col-A', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });
      mockDb.kanbanColumns.get.mockResolvedValue({ id: 'col-A', syncStatus: 'synced' });
      mockApi.put.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockApi.put).toHaveBeenCalledWith('/kanban/cards/card-bulk/move?silent=true', {
        toColumnId: 'col-A', position: 3,
      });
    });
  });

  // -----------------------------------------------------------------
  // Error handling
  // -----------------------------------------------------------------
  describe('error handling', () => {
    it('handles 404 gracefully — removes item from queue', async () => {
      const queueItem = {
        id: 100, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-gone',
        userId: 'user-1', data: {},
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.delete.mockRejectedValue({ response: { status: 404 } });

      const result = await syncPush();

      // Item should be removed from queue
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(100);
      // Task 5: the server rejecting a delete of an already-gone resource is
      // not evidence anything changed — must not trigger kanban invalidation.
      expect(result).toBe(false);
    });

    it('handles 410 gracefully — removes item from queue', async () => {
      const queueItem = {
        id: 101, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-gone',
        userId: 'user-1', data: { title: 'Update' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockRejectedValue({ response: { status: 410 } });

      const result = await syncPush();

      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(101);
      // Task 5: same as 404 — dropped, not pushed.
      expect(result).toBe(false);
    });

    // Task 3 of the offline-first hardening pass: silently dropping a 404/410
    // CREATE means the user's card (or column/board) never existed and nothing
    // ever tells them. A column reconciled to 'synced' and then locally edited
    // to 'updated' makes resolveCardColumnId distrust it and fall back to a
    // dead queued id — making this path reachable for a CREATE, not just a
    // stale DELETE/UPDATE. A CREATE must surface instead of vanishing.
    it('marks an orphaned CREATE failed on 404 instead of silently dropping it', async () => {
      const queueItem = {
        id: 102, type: 'CREATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-orphan',
        userId: 'user-1', data: { columnId: 'col-dead', title: 'Never existed' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockRejectedValue({ response: { status: 404 } });
      mockDb.kanbanCards.get.mockResolvedValue({ id: 'card-orphan' }); // O1: row still in Dexie -> surfaced

      await syncPush();

      // Surfaced (status: 'failed' lights up SyncStatusIndicator's red banner +
      // retry button), not silently deleted.
      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(102, expect.objectContaining({ status: 'failed' }));
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(102);
    });

    it('marks a queue item failed immediately on 400 validation error (no infinite retry)', async () => {
      const queueItem = {
        id: 103, type: 'CREATE' as const, entity: 'KANBAN_CARD' as const, entityId: 'card-toolong',
        userId: 'user-1', data: { columnId: 'col-1', title: 'x'.repeat(600) },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockRejectedValue({ response: { status: 400 } });

      await syncPush();

      // A validation error is permanent — the payload is identical on every attempt,
      // so backoff retries would loop forever. Surface it to the user instead.
      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(103, expect.objectContaining({ status: 'failed' }));
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(103);
    });

    it('marks a queue item failed immediately on 422 unprocessable entity', async () => {
      const queueItem = {
        id: 104, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-invalid',
        userId: 'user-1', data: { title: 'Update' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockRejectedValue({ response: { status: 422 } });

      await syncPush();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(104, expect.objectContaining({ status: 'failed' }));
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(104);
    });

    it('keeps item in queue on other errors (e.g. 500)', async () => {
      const queueItem = {
        id: 102, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-err',
        userId: 'user-1', data: { title: 'Update' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockRejectedValue({ response: { status: 500 } });

      await syncPush();

      // Should NOT delete from queue — will retry on next sync
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
    });

    it('stops the whole run on a transport failure (no response) instead of burning every remaining item', async () => {
      const items = [
        { id: 110, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1', userId: 'user-1', data: { title: 'A' }, createdAt: 1 },
        { id: 111, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-2', userId: 'user-1', data: { title: 'B' }, createdAt: 2 },
        { id: 112, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-3', userId: 'user-1', data: { title: 'C' }, createdAt: 3 },
      ];

      mockDb.syncQueue.toArray.mockResolvedValue(items);
      // First call is the transport failure that trips the break; would-be
      // later calls resolve, so if the loop wrongly kept going we'd see it.
      let putCallCount = 0;
      mockApi.put.mockImplementation(() => {
        putCallCount++;
        return Promise.reject(new Error('Network Error')); // no `.response` — transport failure
      });

      await syncPush();

      // Only item 1 was ever attempted — items 2 and 3 were never touched.
      expect(putCallCount).toBe(1);
      expect(mockApi.put).toHaveBeenCalledWith('/notes/note-1', { title: 'A' });
      expect(mockApi.put).not.toHaveBeenCalledWith('/notes/note-2', expect.anything());
      expect(mockApi.put).not.toHaveBeenCalledWith('/notes/note-3', expect.anything());
      // Nothing was persisted for any of the three items: the triggering item
      // doesn't burn an attempt either (a transport failure isn't evidence its
      // payload is bad), and items 2/3 were never reached to have anything recorded.
      expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // Return value (task 5 — gates useSync's post-push kanban invalidation:
  // it must reflect whether server state actually changed, not merely
  // whether the call ran without throwing)
  // -----------------------------------------------------------------
  describe('return value', () => {
    it('resolves true when every queued item pushes successfully', async () => {
      const queueItem = {
        id: 400, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { title: 'A' }, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockDb.notes.get.mockResolvedValue({ id: 'note-1', updatedAt: new Date(0).toISOString() });

      await expect(syncPush()).resolves.toBe(true);
    });

    it('resolves false when the queue is empty (nothing to push)', async () => {
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      await expect(syncPush()).resolves.toBe(false);
    });

    it('resolves true when earlier items succeeded before a transport failure breaks the run', async () => {
      const items = [
        { id: 401, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-ok', userId: 'user-1', data: { title: 'A' }, createdAt: 1 },
        { id: 402, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-fail', userId: 'user-1', data: { title: 'B' }, createdAt: 2 },
      ];
      mockDb.syncQueue.toArray.mockResolvedValue(items);
      mockDb.notes.get.mockResolvedValue({ id: 'note-ok', updatedAt: new Date(0).toISOString() });
      let putCallCount = 0;
      mockApi.put.mockImplementation(() => {
        putCallCount++;
        if (putCallCount === 1) return Promise.resolve({ data: {} }); // note-ok succeeds
        return Promise.reject(new Error('Network Error')); // note-fail: transport failure, breaks the loop
      });

      await expect(syncPush()).resolves.toBe(true);
    });

    it('resolves false when the very first item is a transport failure (nothing pushed before the break)', async () => {
      const queueItem = {
        id: 403, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-fail',
        userId: 'user-1', data: { title: 'A' }, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockRejectedValue(new Error('Network Error'));

      await expect(syncPush()).resolves.toBe(false);
    });

    // Kanban 3.4: [BACKUP] 2026-09-29 — this test used to pin the old guard,
    // `await syncPush()` resolving false at once while another run was going.
    it('a concurrent call waits for the run in progress and shares its result', async () => {
      let resolveFirst!: () => void;
      const firstCallPromise = new Promise<void>(resolve => { resolveFirst = resolve; });
      const queueItem = {
        id: 404, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-slow',
        userId: 'user-1', data: { id: 'note-slow', title: 'Slow' }, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockImplementation(() => firstCallPromise.then(() => ({ data: {} })));
      mockDb.notes.get.mockResolvedValue({ id: 'note-slow', updatedAt: new Date(0).toISOString() });

      const first = syncPush();
      const second = syncPush();
      let secondSettled = false;
      void second.then(() => { secondSettled = true; });

      await new Promise(r => setTimeout(r, 0));
      expect(secondSettled).toBe(false); // still waiting on the run in progress

      resolveFirst();
      expect(second).toBe(first);
      await expect(second).resolves.toBe(true);
    });
  });

  // -----------------------------------------------------------------
  // Concurrency guard — kanban 3.4: never two runs at once, and whatever
  // was queued during a run is pushed before a concurrent caller resumes.
  // -----------------------------------------------------------------
  describe('concurrency guard', () => {
    const noteCreate = (id: number, entityId: string) => ({
      id, type: 'CREATE' as const, entity: 'NOTE' as const, entityId,
      userId: 'user-1', data: { id: entityId, title: entityId }, createdAt: Date.now(),
    });

    beforeEach(() => {
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.notes.get.mockResolvedValue({ id: 'n', updatedAt: new Date(0).toISOString() });
    });

    it('never runs two passes at once, and coalesces concurrent calls into one follow-up pass', async () => {
      mockDb.syncQueue.toArray.mockResolvedValue([noteCreate(200, 'note-a')]);
      let active = 0;
      let maxActive = 0;
      mockApi.post.mockImplementation(async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(r => setTimeout(r, 5));
        active--;
        return { data: {} };
      });

      await Promise.all([syncPush(), syncPush(), syncPush()]);

      expect(maxActive).toBe(1);
      // The first run's pass, plus ONE follow-up pass for the two calls made
      // during it — not one per call.
      expect(mockApi.post).toHaveBeenCalledTimes(2);
    });

    it('pushes what was queued during a run before the concurrent caller resumes', async () => {
      let resolveFirst!: () => void;
      const firstPost = new Promise<void>(resolve => { resolveFirst = resolve; });
      mockDb.syncQueue.toArray
        .mockResolvedValueOnce([noteCreate(201, 'note-first')])
        .mockResolvedValue([noteCreate(202, 'note-second')]);
      mockApi.post.mockImplementation((_url: string, body: { id: string }) =>
        body.id === 'note-first' ? firstPost.then(() => ({ data: {} })) : Promise.resolve({ data: {} }),
      );

      const first = syncPush();
      // e.g. the second of two quick kanban moves, queued while the first is in flight
      const second = syncPush();
      resolveFirst();
      await second;

      expect(mockApi.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ id: 'note-second' }));
      await first;
    });

    it('starts a fresh run once the previous one is over', async () => {
      mockDb.syncQueue.toArray.mockResolvedValue([noteCreate(203, 'note-c')]);
      mockApi.post.mockResolvedValue({ data: {} });

      await syncPush();
      await syncPush();

      expect(mockApi.post).toHaveBeenCalledTimes(2);
    });
  });

  // -----------------------------------------------------------------
  // Offline guard
  // -----------------------------------------------------------------
  describe('offline guard', () => {
    // navigator.onLine is a getter on Navigator.prototype, not an own
    // property of the instance — Object.getOwnPropertyDescriptor(navigator,
    // 'onLine') returns undefined, so an afterEach guarded on that descriptor
    // never restores anything and a value set here leaks into later,
    // unrelated tests. vi.spyOn(..., 'get') + vi.restoreAllMocks() replaces
    // the prototype getter for the spy's lifetime and genuinely undoes it.
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('does no work at all when navigator.onLine is false', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

      const queueItem = {
        id: 210, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-offline',
        userId: 'user-1', data: { id: 'note-offline', title: 'Offline' },
        createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);

      const result = await syncPush();

      // Bails out before even reading the queue — nothing was attempted.
      expect(mockDb.syncQueue.toArray).not.toHaveBeenCalled();
      expect(mockApi.post).not.toHaveBeenCalled();
      // Task 5: false tells useSync there is nothing to invalidate for this call.
      expect(result).toBe(false);
    });

    it('restores navigator.onLine after the previous test instead of leaking false into this one', () => {
      // No spy set up in THIS test — if afterEach's restore were a no-op
      // (the bug being guarded against), this would still read false from
      // the previous test's override.
      expect(navigator.onLine).toBe(true);
    });

    it('processes the queue normally once back online', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);

      const queueItem = {
        id: 211, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-online',
        userId: 'user-1', data: { id: 'note-online', title: 'Online' },
        createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.notes.get.mockResolvedValue({
        id: 'note-online', updatedAt: new Date(queueItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      expect(mockApi.post).toHaveBeenCalledTimes(1);
    });
  });

  // -----------------------------------------------------------------
  // syncStatus update after push
  // -----------------------------------------------------------------
  describe('syncStatus update', () => {
    it('updates syncStatus to "synced" after successful push when no pending items', async () => {
      const now = Date.now();
      const queueItem = {
        id: 300, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { title: 'Updated' },
        createdAt: now,
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      // Note was last updated BEFORE the queue item was created
      mockDb.notes.get.mockResolvedValue({
        id: 'note-1', updatedAt: new Date(now - 5000).toISOString(),
      });

      await syncPush();

      expect(mockDb.notes.update).toHaveBeenCalledWith('note-1', { syncStatus: 'synced' });
    });

    it('does NOT update syncStatus if note was modified after queue item creation (race condition)', async () => {
      const now = Date.now();
      const queueItem = {
        id: 301, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-1',
        userId: 'user-1', data: { title: 'Updated' },
        createdAt: now - 5000, // queue item created 5 seconds ago
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.put.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      // Note was updated AFTER the queue item — user typed more
      mockDb.notes.get.mockResolvedValue({
        id: 'note-1', updatedAt: new Date(now).toISOString(),
      });

      await syncPush();

      // Queue item removed (push succeeded)
      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(301);
      // But notes.update should NOT be called (race condition protection)
      expect(mockDb.notes.update).not.toHaveBeenCalled();
    });

    it('does NOT update syncStatus for DELETE operations', async () => {
      const queueItem = {
        id: 302, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'note-del',
        userId: 'user-1', data: {},
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockApi.delete.mockResolvedValue({ data: {} });

      await syncPush();

      expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(302);
      // Should NOT attempt to update syncStatus (entity was deleted)
      expect(mockDb.notes.update).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------
  // User isolation
  // -----------------------------------------------------------------
  describe('user isolation', () => {
    it('only processes queue items belonging to current user', async () => {
      const myItem = {
        id: 400, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-mine',
        userId: 'user-1', data: { id: 'note-mine', title: 'Mine' },
        createdAt: Date.now(),
      };
      const otherItem = {
        id: 401, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'note-other',
        userId: 'user-2', data: { id: 'note-other', title: 'Other' },
        createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([myItem, otherItem]);
      mockApi.post.mockResolvedValue({ data: {} });
      mockDb.syncQueue.count.mockResolvedValue(0);
      mockDb.notes.get.mockResolvedValue({
        id: 'note-mine', updatedAt: new Date(myItem.createdAt - 1000).toISOString(),
      });

      await syncPush();

      // Only my item should have been pushed
      expect(mockApi.post).toHaveBeenCalledTimes(1);
      expect(mockApi.post).toHaveBeenCalledWith('/notes', expect.objectContaining({ title: 'Mine' }));
    });

    it('does nothing if no user is logged in', async () => {
      mockAuthStore.getState.mockReturnValue({ user: null as unknown as { id: string } });

      mockDb.syncQueue.toArray.mockResolvedValue([
        { id: 500, type: 'CREATE', entity: 'NOTE', entityId: 'x', userId: 'user-1', data: {}, createdAt: Date.now() },
      ]);

      const result = await syncPush();

      // Should bail out immediately
      expect(mockApi.post).not.toHaveBeenCalled();
      expect(mockApi.put).not.toHaveBeenCalled();
      expect(mockApi.delete).not.toHaveBeenCalled();
      // Consistent with the offline-guard sibling test — false, not undefined.
      expect(result).toBe(false);
    });
  });

  // -----------------------------------------------------------------
  // retryFailedSyncItems (M2 sync surfacing)
  // -----------------------------------------------------------------
  describe('retryFailedSyncItems', () => {
    it('resets failed items of the current user to pending and triggers a push', async () => {
      const failedItem = {
        id: 904, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f4',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
        attempts: 5, status: 'failed' as const, lastError: 'boom',
      };

      // where('status').equals('failed').filter(...).toArray()
      mockDb.syncQueue.toArray.mockResolvedValue([failedItem]);

      await retryFailedSyncItems();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(904, expect.objectContaining({
        status: 'pending',
        attempts: 0,
      }));
    });

    it('does nothing when there are no failed items', async () => {
      mockDb.syncQueue.toArray.mockResolvedValue([]);

      await retryFailedSyncItems();

      expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
    });

    // P1: a failed CREATE is retried with the CURRENT Dexie values of the user-editable fields, so the server
    // never receives the stale creation payload (e.g. oversized content that failed validation).
    describe('P1 refreshes the CREATE payload from Dexie', () => {
      const mk = (entity: 'NOTE' | 'NOTEBOOK' | 'TAG', data: Record<string, unknown>) => ({
        id: 990, type: 'CREATE' as const, entity, entityId: 'e-p1', userId: 'user-1',
        data: { id: 'e-p1', ...data }, createdAt: 5000, attempts: 5, status: 'failed' as const, lastError: 'validation',
      });

      it('P1a: NOTE CREATE with BIG content, Dexie small -> payload carries small content and title', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTE', { title: 'old', content: 'BIG', notebookId: 'nb' })]);
        mockDb.notes.get.mockResolvedValue({ id: 'e-p1', title: 'new', content: 'small', isVault: false, isEncrypted: false });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          status: 'pending',
          data: { id: 'e-p1', title: 'new', content: 'small', notebookId: 'nb' },
        }));
        expect(mockDb.syncQueue.add).not.toHaveBeenCalled();
      });

      it('P1b: NOTEBOOK CREATE + local rename -> payload carries the new name', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTEBOOK', { name: 'old' })]);
        mockDb.notebooks.get.mockResolvedValue({ id: 'e-p1', name: 'renamed' });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { id: 'e-p1', name: 'renamed' },
        }));
      });

      it('P1c: TAG CREATE + local rename -> payload carries the new name, isVault untouched', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('TAG', { name: 'old', isVault: false })]);
        mockDb.tags.get.mockResolvedValue({ id: 'e-p1', name: 'renamed', isVault: false });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { id: 'e-p1', name: 'renamed', isVault: false },
        }));
      });

      it.each([['isVault'], ['isEncrypted']])('P1d: NOTE with %s -> payload unchanged', async (flag) => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTE', { title: 'old', content: 'cipher' })]);
        mockDb.notes.get.mockResolvedValue({ id: 'e-p1', title: 'x', content: 'other', [flag]: true });

        await retryFailedSyncItems();

        const arg = mockDb.syncQueue.update.mock.calls[0][1];
        expect(arg.data).toBeUndefined();
      });

      it('S2: payload vault, Dexie row in chiaro -> payload unchanged', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTE', { title: 'old', content: 'cipher', isVault: true })]);
        mockDb.notes.get.mockResolvedValue({ id: 'e-p1', title: 'x', content: 'plain', isVault: false, isEncrypted: false });

        await retryFailedSyncItems();

        const arg = mockDb.syncQueue.update.mock.calls[0][1];
        expect(arg.data).toBeUndefined();
      });

      it('S2b: payload encrypted, Dexie row in chiaro -> payload unchanged', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTE', { title: 'old', content: 'cipher', isEncrypted: true })]);
        mockDb.notes.get.mockResolvedValue({ id: 'e-p1', title: 'x', content: 'plain' });

        await retryFailedSyncItems();

        const arg = mockDb.syncQueue.update.mock.calls[0][1];
        expect(arg.data).toBeUndefined();
      });

      it('S4: failed NOTE CREATE refreshed, Dexie updatedAt > item.createdAt, POST 200, queue empty -> synced', async () => {
        const failedItem = { ...mk('NOTE', { title: 'old', content: 'big', notebookId: 'nb' }), createdAt: 1000 };
        const pendingItem = { ...failedItem, status: 'pending' as const };
        const dexieNote = {
          id: 'e-p1', title: 'new', content: 'small', isVault: false, isEncrypted: false,
          ownership: 'owned', notebookId: 'nb', updatedAt: new Date(Date.now() - 1000).toISOString(),
        };
        mockDb.notes.get.mockResolvedValue(dexieNote);
        mockDb.syncQueue.toArray
          .mockResolvedValueOnce([failedItem]) // retryFailedSyncItems
          .mockResolvedValue([pendingItem]);   // push triggered by the retry
        mockDb.syncQueue.count.mockResolvedValue(0);
        mockApi.post.mockResolvedValue({ data: {} });

        await retryFailedSyncItems();
        await vi.waitFor(() => expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(990));
        await syncPush(); // drain any in-flight run

        expect(mockApi.post).toHaveBeenCalledWith('/notes', expect.objectContaining({ id: 'e-p1' }));
        expect(mockDb.notes.update).toHaveBeenCalledWith('e-p1', { syncStatus: 'synced' });
      });

      it('T2a: KANBAN_CARD CREATE failed 400 with long title, Dexie short -> payload carries the short title; null description dropped', async () => {
        const item = { ...mk('NOTE', {}), entity: 'KANBAN_CARD' as const, data: { id: 'e-p1', columnId: 'col', title: 'LONG', description: 'old' } };
        mockDb.syncQueue.toArray.mockResolvedValue([item]);
        mockDb.kanbanCards.get.mockResolvedValue({ id: 'e-p1', title: 'short', description: null });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { id: 'e-p1', columnId: 'col', title: 'short' },
        }));
      });

      it('T2b: TASK_ITEM CREATE failed -> text, priority, dueDate refreshed, taskListId untouched', async () => {
        const item = { ...mk('NOTE', {}), entity: 'TASK_ITEM' as const, data: { id: 'e-p1', taskListId: 'tl', text: 'LONG', priority: 'LOW', dueDate: null } };
        mockDb.syncQueue.toArray.mockResolvedValue([item]);
        mockDb.taskItems.get.mockResolvedValue({ id: 'e-p1', taskListId: 'other', text: 'short', priority: 'HIGH', dueDate: '2026-10-05' });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { id: 'e-p1', taskListId: 'tl', text: 'short', priority: 'HIGH', dueDate: '2026-10-05' },
        }));
      });

      it('T2c: KANBAN_BOARD CREATE, Dexie description null -> key removed, _localColumnIds and columnTitles untouched', async () => {
        const item = { ...mk('NOTE', {}), entity: 'KANBAN_BOARD' as const, data: { id: 'e-p1', title: 'LONG', description: 'old', _localColumnIds: ['c1', 'c2'], columnTitles: ['A', 'B'] } };
        mockDb.syncQueue.toArray.mockResolvedValue([item]);
        mockDb.kanbanBoards.get.mockResolvedValue({ id: 'e-p1', title: 'short', description: null });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { id: 'e-p1', title: 'short', _localColumnIds: ['c1', 'c2'], columnTitles: ['A', 'B'] },
        }));
      });

      it.each([
        ['KANBAN_COLUMN', 'kanbanColumns', { id: 'e-p1', boardId: 'b', title: 'LONG' }],
        ['TASK_LIST', 'taskLists', { id: 'e-p1', title: 'LONG' }],
      ] as const)('T2d: %s CREATE failed -> title refreshed from Dexie', async (entity, table, data) => {
        mockDb.syncQueue.toArray.mockResolvedValue([{ ...mk('NOTE', {}), entity, data }]);
        mockDb[table].get.mockResolvedValue({ id: 'e-p1', title: 'short' });

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(990, expect.objectContaining({
          data: { ...data, title: 'short' },
        }));
      });

      it('P1e (O1): Dexie row missing -> the failed CREATE is removed, not re-queued', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk('NOTEBOOK', { name: 'old' })]);
        mockDb.notebooks.get.mockResolvedValue(undefined);

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(990);
        expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
      });
    });

    // Task 5 of the offline-first hardening pass: retryFailedSyncItems cleared
    // failureCounts directly instead of calling the existing clearFailure()
    // helper, which also clears transportFailureSince. A retried item that
    // hits a FRESH transport failure right after being retried was judged
    // against the OLD "stuck since" timestamp from before the retry — able to
    // trip the 10-minute ceiling on attempt one, mislabeling a brand-new blip
    // as a persisted outage.
    describe('transportFailureSince', () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it('is cleared on retry, not just the backoff count', async () => {
        vi.useFakeTimers();
        const item = {
          id: 970, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-retry-stale',
          userId: 'user-1', data: { title: 'X' }, attempts: 4, createdAt: Date.now(),
        };
        mockDb.notes.get.mockResolvedValue({ id: 'note-retry-stale', ownership: 'owned' });

        // 1) A transport failure stamps the "stuck since" timestamp (T0) —
        // item stays pending, not failed yet.
        mockDb.syncQueue.toArray.mockResolvedValueOnce([item]);
        mockApi.put.mockRejectedValueOnce(new Error('Network Error')); // no `.response`
        await syncPush();

        // 2) A real server rejection reaches MAX_RETRIES (attempts was
        // already 4) and marks the item 'failed' via recordFailure, which
        // only clears failureCounts — T0 is now stale AND the item is
        // terminal, the exact combination a real queue can reach.
        mockDb.syncQueue.toArray.mockResolvedValueOnce([item]);
        mockApi.put.mockRejectedValueOnce({ response: { status: 500 } });
        await syncPush();
        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(970, expect.objectContaining({ status: 'failed' }));
        mockDb.syncQueue.update.mockClear();

        // 3) Real time passes well past the 10-minute ceiling, measured from T0.
        vi.advanceTimersByTime(10 * 60 * 1000 + 1);

        // 4) User clicks retry. retryFailedSyncItems finds the item, resets
        // it, and fires its own immediate follow-up push — which hits a
        // FRESH transport failure (network still down). If T0 wasn't
        // cleared, this single fresh blip looks like it's already been down
        // for 10+ minutes.
        mockDb.syncQueue.toArray.mockResolvedValueOnce([item]); // retryFailedSyncItems' own query
        mockDb.syncQueue.toArray.mockResolvedValueOnce([item]); // its follow-up syncPush()
        mockApi.put.mockRejectedValue(new Error('Network Error')); // no `.response`, from here on
        await retryFailedSyncItems();
        await vi.advanceTimersByTimeAsync(0); // let the fire-and-forget follow-up push settle

        expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(970, expect.objectContaining({
          status: 'failed', lastError: 'network',
        }));
      });
    });
  });

  // -----------------------------------------------------------------
  // Failure persistence (M2 sync surfacing)
  // -----------------------------------------------------------------
  describe('failure persistence', () => {
    // The three tests below used to reject with a bare `new Error(...)` — no
    // `.response` — and assert that `attempts` incremented. That was exactly
    // the bug this task fixes: a response-less rejection is a transport
    // failure (network gone), not the server rejecting the payload, so it
    // must NOT burn a retry attempt — see the "transport failure" test above
    // for the queue-wide consequence. These now reject with a `.response`
    // (a real server answer, e.g. a transient 500) to exercise recordFailure
    // on the failure mode it actually models: the server saying no.
    it('persists attempts and lastError on push failure with a server response', async () => {
      const queueItem = {
        id: 901, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f1',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-f1', ownership: 'owned' });
      mockApi.put.mockRejectedValue(Object.assign(new Error('Internal Server Error'), { response: { status: 500 } }));

      await syncPush();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(901, expect.objectContaining({
        attempts: 1,
        status: 'pending',
        lastError: 'Internal Server Error',
      }));
      // Item must stay in the queue
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(901);
    });

    it('marks item failed (terminal) when persisted attempts reach MAX_RETRIES via repeated server responses', async () => {
      // attempts: 4 persisted → this failure is the 5th → terminal
      const queueItem = {
        id: 902, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f2',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
        attempts: 4,
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-f2', ownership: 'owned' });
      mockApi.put.mockRejectedValue(Object.assign(new Error('Still down'), { response: { status: 503 } }));

      await syncPush();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(902, expect.objectContaining({
        attempts: 5,
        status: 'failed',
        lastError: 'Still down',
      }));
    });

    it('stringifies non-Error rejections into lastError (server response, not transport failure)', async () => {
      const queueItem = {
        id: 906, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f5',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-f5', ownership: 'owned' });
      // Not `instanceof Error`, but still a server answer (has `.response`) —
      // exercises recordFailure's `String(error)` fallback without tripping
      // the response-less-error break.
      mockApi.put.mockRejectedValue({ response: { status: 500 }, toString: () => 'plain string failure' });

      await syncPush();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(906, expect.objectContaining({
        lastError: 'plain string failure',
      }));
    });

    it('does NOT burn an attempt on the triggering item for a transport failure (no response)', async () => {
      const queueItem = {
        id: 907, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f6',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-f6', ownership: 'owned' });
      mockApi.put.mockRejectedValue(new Error('Network Error')); // no `.response`

      await syncPush();

      // recordFailure is never reached for a transport failure — nothing is
      // persisted, so the item comes back exactly as-is on the next attempt.
      expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
    });

    it('skips items with status=failed entirely (no API call)', async () => {
      const queueItem = {
        id: 903, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-f3',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
        attempts: 5, status: 'failed' as const,
      };

      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);

      await syncPush();

      expect(mockApi.put).not.toHaveBeenCalled();
      expect(mockApi.post).not.toHaveBeenCalled();
      expect(mockApi.delete).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
    });

    // J1: FIFO per entity. A later item of the same entity must never overtake an earlier one that is
    // failing (retryable) or backing off.
    describe('FIFO per entity', () => {
      const mk = (id: number, entityId: string, extra: Record<string, unknown> = {}) => ({
        id, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId,
        userId: 'user-1', data: { title: `t${id}` }, createdAt: Date.now() + id, ...extra,
      });
      const serverErr = (status: number, message?: string) =>
        Object.assign(new Error('srv'), { response: { status, data: message ? { message } : {} } });

      beforeEach(() => {
        mockDb.notes.get.mockResolvedValue({ id: 'x', ownership: 'owned' });
      });

      it('(a) first item gets 503 -> second of the same note is not sent and stays untouched', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk(1001, 'fifo-a'), mk(1002, 'fifo-a')]);
        mockApi.put.mockRejectedValue(serverErr(503));

        await syncPush();

        expect(mockApi.put).toHaveBeenCalledTimes(1);
        expect(mockDb.syncQueue.update).toHaveBeenCalledTimes(1);
        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(1001, expect.objectContaining({ attempts: 1, status: 'pending' }));
        expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(1002, expect.anything());
      });

      it('(b) first item in backoff -> second of the same note does not go out', async () => {
        const q = [mk(1011, 'fifo-b'), mk(1012, 'fifo-b')];
        mockDb.syncQueue.toArray.mockResolvedValue(q);
        mockApi.put.mockRejectedValue(serverErr(503));
        await syncPush(); // item 1011 now in backoff
        mockApi.put.mockReset();
        mockApi.put.mockResolvedValue({ data: {} });
        mockDb.syncQueue.update.mockClear();

        await syncPush();

        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
      });

      it('(c) items of another note are not blocked', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk(1021, 'fifo-c1'), mk(1022, 'fifo-c2')]);
        mockApi.put.mockRejectedValueOnce(serverErr(503)).mockResolvedValue({ data: {} });
        mockDb.syncQueue.count.mockResolvedValue(0);

        await syncPush();

        expect(mockApi.put).toHaveBeenCalledTimes(2);
        expect(mockApi.put).toHaveBeenLastCalledWith('/notes/fifo-c2', expect.anything());
      });

      it('(d) a permanently failed first item does not block the second', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mk(1031, 'fifo-d', { status: 'failed' as const, attempts: 5 }), mk(1032, 'fifo-d'),
        ]);
        mockApi.put.mockResolvedValue({ data: {} });
        mockDb.syncQueue.count.mockResolvedValue(0);

        await syncPush();

        expect(mockApi.put).toHaveBeenCalledTimes(1);
        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1032);
      });

      // K2: archiveBusy is transient server-side congestion, not a rejection of the payload: it must not
      // consume attempts (3 busy answers in a row must not walk an item toward 'failed').
      it('(e) 503 archiveBusy keeps the item pending, attempts untouched, 2 min delay, entity blocked', async () => {
        vi.useFakeTimers();
        try {
          vi.setSystemTime(new Date('2026-10-01T10:00:00Z'));
          const q = [mk(1041, 'fifo-e', { attempts: 3 }), mk(1042, 'fifo-e')];
          mockDb.syncQueue.toArray.mockResolvedValue(q);
          mockApi.put.mockRejectedValue(serverErr(503, 'errors.notes.archiveBusy'));

          await syncPush();

          expect(mockApi.put).toHaveBeenCalledTimes(1);
          expect(mockDb.syncQueue.update).not.toHaveBeenCalled(); // no attempts / status change
          expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();

          // before 2 minutes: no retry at all
          vi.advanceTimersByTime(119_000);
          mockApi.put.mockClear();
          await syncPush();
          expect(mockApi.put).not.toHaveBeenCalled();

          // after 2 minutes: retried (and the later item still waits behind the first one)
          vi.advanceTimersByTime(2_000);
          mockApi.put.mockResolvedValue({ data: {} });
          mockDb.syncQueue.count.mockResolvedValue(0);
          await syncPush();
          expect(mockApi.put).toHaveBeenCalledTimes(2);
          expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1041);
          // order: 1041 goes out before 1042 (guard, green before the 1.13.3 fix too)
          expect(mockApi.put).toHaveBeenNthCalledWith(1, '/notes/fifo-e', { title: 't1041' });
          expect(mockApi.put).toHaveBeenNthCalledWith(2, '/notes/fifo-e', { title: 't1042' });
        } finally {
          vi.useRealTimers();
        }
      });

      // ---- 1.13.3 queue model (Q1-Q7) ----
      const mkCreate = (id: number, entityId: string, extra: Record<string, unknown> = {}) => ({
        id, type: 'CREATE' as const, entity: 'NOTE' as const, entityId,
        userId: 'user-1', data: { id: entityId, title: 'T', content: '<p>c</p>' }, createdAt: Date.now() + id, ...extra,
      });

      it('A1: a failed (validation) NOTE CREATE holds back the UPDATEs of the same note', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkCreate(1101, 'q-a1', { status: 'failed' as const, lastError: 'validation' }), mk(1102, 'q-a1'),
        ]);
        mockApi.put.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1102);
      });

      it.each([
        ['network', { lastError: 'network' }],
        ['not_found', { lastError: 'not_found' }],
        ['attempts exhausted', { attempts: 5, lastError: 'srv' }],
      ])('A2: a failed NOTE CREATE (%s) holds back the UPDATEs of the same note', async (_name, extra) => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkCreate(1111, 'q-a2', { status: 'failed' as const, ...extra }), mk(1112, 'q-a2'),
        ]);
        mockApi.put.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
      });

      it('A3: a CREATE that reaches MAX_RETRIES (500) turns failed and the UPDATE is not sent, not even next run', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mkCreate(1121, 'q-a3', { attempts: 4 }), mk(1122, 'q-a3')]);
        mockApi.post.mockRejectedValue(serverErr(500));

        await syncPush();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(1121, expect.objectContaining({ status: 'failed' }));
        expect(mockApi.put).not.toHaveBeenCalled();

        // next run: the CREATE is now persisted as failed
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkCreate(1121, 'q-a3', { attempts: 5, status: 'failed' as const }), mk(1122, 'q-a3'),
        ]);
        await syncPush();
        expect(mockApi.put).not.toHaveBeenCalled();
      });

      it('A4 (guard): pending CREATE + UPDATE -> post goes out before put', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mkCreate(1131, 'q-a4'), mk(1132, 'q-a4')]);
        mockApi.post.mockResolvedValue({ data: {} });
        mockApi.put.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.post).toHaveBeenCalledTimes(1);
        expect(mockApi.put).toHaveBeenCalledTimes(1);
        expect(mockApi.post.mock.invocationCallOrder[0]).toBeLessThan(mockApi.put.mock.invocationCallOrder[0]);
      });

      it('A5: an UPDATE that hits MAX_RETRIES does not block; the next UPDATE goes out and supersedes it', async () => {
        const first = mk(1141, 'q-a5', { attempts: 4 });
        const second = mk(1142, 'q-a5');
        // first read: the queue as stored; later reads (dropSupersededItems): the first one is now failed
        mockDb.syncQueue.toArray
          .mockResolvedValueOnce([first, second])
          .mockResolvedValue([{ ...first, status: 'failed' as const }, second]);
        mockApi.put.mockRejectedValueOnce(serverErr(500)).mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.put).toHaveBeenCalledTimes(2);
        expect(mockApi.put).toHaveBeenLastCalledWith('/notes/q-a5', { title: 't1142' });
        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1142);
        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1141);
      });

      it('A5b: a failed UPDATE only partly covered by the successful one stays', async () => {
        const failedUpd = mk(1151, 'q-a5b', { status: 'failed' as const, attempts: 5, data: { title: 'a', content: 'old' } });
        const next = mk(1152, 'q-a5b', { data: { content: 'new' } });
        mockDb.syncQueue.toArray.mockResolvedValue([failedUpd, next]);
        mockApi.put.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1152);
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1151);
      });

      it('A6: a CREATE rejected with 404 in this run holds back the later UPDATE (blocked in the same run)', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mkCreate(1161, 'q-a6'), mk(1162, 'q-a6')]);
        mockApi.post.mockRejectedValue(serverErr(404));

        await syncPush();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(1161, expect.objectContaining({ status: 'failed', lastError: 'not_found' }));
        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1162);
      });

      // O1: CREATE 404 on an entity whose Dexie row is gone -> dropped, not surfaced as failed
      const mkE = (id: number, entity: 'KANBAN_BOARD' | 'KANBAN_CARD' | 'TASK_ITEM', type: 'CREATE' | 'UPDATE' | 'DELETE', entityId: string, extra: Record<string, unknown> = {}) => ({
        id, type, entity, entityId, userId: 'user-1', data: { id: entityId, columnId: 'col-o1', taskListId: 'tl-o1' }, createdAt: Date.now() + id, ...extra,
      });

      it('O1a: [board CREATE failed, card CREATE 404, board DELETE 404], Dexie rows absent -> all removed, nothing failed', async () => {
        const queue = [
          mkE(1301, 'KANBAN_BOARD', 'CREATE', 'b-o1', { status: 'failed' as const, lastError: 'validation' }),
          mkE(1302, 'KANBAN_CARD', 'CREATE', 'c-o1'),
          mkE(1303, 'KANBAN_BOARD', 'DELETE', 'b-o1'),
        ];
        mockDb.syncQueue.toArray.mockResolvedValue(queue);
        mockDb.kanbanBoards.get.mockResolvedValue(undefined);
        mockDb.kanbanCards.get.mockResolvedValue(undefined);
        mockApi.post.mockRejectedValue(serverErr(404));
        mockApi.delete.mockRejectedValue(serverErr(404));

        await syncPush();

        for (const id of [1301, 1302, 1303]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
        const failedUpdates = mockDb.syncQueue.update.mock.calls.filter((c: unknown[]) => (c[1] as { status?: string }).status === 'failed');
        expect(failedUpdates).toHaveLength(0);
      });

      it('O1b: TASK_ITEM CREATE 404 with the Dexie row absent -> removed', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mkE(1311, 'TASK_ITEM', 'CREATE', 'ti-o1')]);
        mockDb.taskItems.get.mockResolvedValue(undefined);
        mockApi.post.mockRejectedValue(serverErr(404));

        await syncPush();

        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1311);
        expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(1311, expect.objectContaining({ status: 'failed' }));
      });

      it('O1c: TASK_ITEM CREATE 404 with the Dexie row present -> failed not_found as before', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mkE(1321, 'TASK_ITEM', 'CREATE', 'ti-o1c')]);
        mockDb.taskItems.get.mockResolvedValue({ id: 'ti-o1c' });
        mockApi.post.mockRejectedValue(serverErr(404));

        await syncPush();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(1321, expect.objectContaining({ status: 'failed', lastError: 'not_found' }));
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1321);
      });

      it('O1d: retryFailedSyncItems drops a failed CREATE whose Dexie row is gone (and its followers), no re-queue', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkE(1331, 'KANBAN_BOARD', 'CREATE', 'b-o1d', { status: 'failed' as const, lastError: 'validation' }),
          mkE(1332, 'KANBAN_BOARD', 'UPDATE', 'b-o1d', { status: 'failed' as const }),
        ]);
        mockDb.kanbanBoards.get.mockResolvedValue(undefined);

        await retryFailedSyncItems();

        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1331);
        expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(1332);
        expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(1331, expect.anything());
        expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(1332, expect.anything());
      });

      it('T1: TASK_LIST DELETE 404 purges the failed TASK_LIST CREATE and its TASK_ITEM children (Dexie rows present), not other lists', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkE(1341, 'TASK_ITEM', 'CREATE', 'ti-t1', { status: 'failed' as const, lastError: 'not_found', data: { id: 'ti-t1', taskListId: 'tl-t1' } }),
          mkE(1342, 'TASK_ITEM', 'CREATE', 'ti-other', { status: 'failed' as const, lastError: 'not_found', data: { id: 'ti-other', taskListId: 'tl-other' } }),
          { ...mkE(1343, 'TASK_ITEM', 'CREATE', 'tl-t1'), entity: 'TASK_LIST' as const, status: 'failed' as const, data: { id: 'tl-t1' } },
          { ...mkE(1344, 'TASK_ITEM', 'DELETE', 'tl-t1'), entity: 'TASK_LIST' as const, data: {} },
        ]);
        mockDb.taskItems.get.mockResolvedValue({ id: 'ti-t1' });
        mockApi.delete.mockRejectedValue(serverErr(404));

        await syncPush();

        for (const id of [1341, 1343, 1344]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1342);
      });

      it.each([
        ['404', serverErr(404)],
        ['200', null],
      ])('T1b: TASK_LIST DELETE (%s) purges TASK_ITEM children (CREATE failed, UPDATE pending), not other lists', async (_n, err) => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkE(1351, 'TASK_ITEM', 'CREATE', 'ti-a', { status: 'failed' as const, lastError: 'validation', data: { id: 'ti-a', taskListId: 'tl-t1b' } }),
          mkE(1352, 'TASK_ITEM', 'UPDATE', 'ti-a', { status: 'pending' as const, data: { text: 'x', taskListId: 'tl-t1b' } }),
          mkE(1353, 'TASK_ITEM', 'CREATE', 'ti-other', { status: 'failed' as const, data: { id: 'ti-other', taskListId: 'tl-other' } }),
          { ...mkE(1354, 'TASK_ITEM', 'DELETE', 'tl-t1b'), entity: 'TASK_LIST' as const, data: {} },
        ]);
        mockDb.taskItems.get.mockResolvedValue({ id: 'ti-a' });
        if (err) mockApi.delete.mockRejectedValue(err); else mockApi.delete.mockResolvedValue({ data: {} });

        await syncPush();

        for (const id of [1351, 1352, 1354]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1353);
      });

      it.each([
        ['404', serverErr(404)],
        ['200', null],
      ])('M3:[failed CREATE, UPDATE, DELETE] -> DELETE (%s) purges all three, no put', async (_n, err) => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkCreate(1171, 'q-m3', { status: 'failed' as const, lastError: 'validation' }),
          mk(1172, 'q-m3'),
          { id: 1173, type: 'DELETE' as const, entity: 'NOTE' as const, entityId: 'q-m3', userId: 'user-1', data: {}, createdAt: Date.now() + 1173 },
        ]);
        if (err) mockApi.delete.mockRejectedValue(err); else mockApi.delete.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockApi.post).not.toHaveBeenCalled();
        expect(mockApi.delete).toHaveBeenCalledWith('/notes/q-m3');
        for (const id of [1171, 1172, 1173]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
      });

      it('S1: TASK_LIST [failed CREATE, UPDATE, DELETE], DELETE 404 -> all three purged, no put', async () => {
        const tl = (id: number, type: 'CREATE' | 'UPDATE' | 'DELETE', extra: Record<string, unknown> = {}) => ({
          id, type, entity: 'TASK_LIST' as const, entityId: 'tl-s1', userId: 'user-1',
          data: type === 'DELETE' ? {} : { title: 'x' }, createdAt: Date.now() + id, ...extra,
        });
        mockDb.syncQueue.toArray.mockResolvedValue([
          tl(1181, 'CREATE', { status: 'failed' as const, lastError: 'forbidden' }),
          tl(1182, 'UPDATE'),
          tl(1183, 'DELETE'),
        ]);
        mockApi.delete.mockRejectedValue(serverErr(404));

        await syncPush();

        expect(mockApi.put).not.toHaveBeenCalled();
        expect(mockApi.post).not.toHaveBeenCalled();
        expect(mockApi.delete).toHaveBeenCalledWith('/tasklists/tl-s1');
        for (const id of [1181, 1182, 1183]) expect(mockDb.syncQueue.delete).toHaveBeenCalledWith(id);
      });

      it('M2: a NOTE CREATE waits while the CREATE of its notebook is still queued', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([
          mkCreate(1181, 'q-m2', { data: { id: 'q-m2', title: 'T', notebookId: 'nb-new' } }),
        ]);
        mockDb.syncQueue.count.mockResolvedValue(1);
        mockApi.post.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.post).not.toHaveBeenCalledWith('/notes', expect.anything());
        expect(mockDb.syncQueue.delete).not.toHaveBeenCalledWith(1181);
      });

      it('413 -> failed immediately as validation, attempts untouched', async () => {
        mockDb.syncQueue.toArray.mockResolvedValue([mk(1191, 'q-413')]);
        mockApi.put.mockRejectedValue(serverErr(413));

        await syncPush();

        expect(mockDb.syncQueue.update).toHaveBeenCalledWith(1191, { status: 'failed', lastError: 'validation' });
      });

      it.each([['NOTEBOOK', '/notebooks'], ['TAG', '/tags']] as const)(
        'R6: a 409 on a %s CREATE -> failed immediately as validation, attempts untouched', async (entity, url) => {
          const id = entity === 'NOTEBOOK' ? 1211 : 1212;
          mockDb.syncQueue.toArray.mockResolvedValue([{
            id, type: 'CREATE' as const, entity, entityId: `r6-${entity}`,
            userId: 'user-1', data: { id: `r6-${entity}`, name: 'N' }, createdAt: Date.now() + id,
          }]);
          mockApi.post.mockRejectedValue(serverErr(409));

          await syncPush();

          expect(mockApi.post).toHaveBeenCalledWith(url, expect.anything());
          expect(mockDb.syncQueue.update).toHaveBeenCalledWith(id, { status: 'failed', lastError: 'validation' });
        });

      // The caller (useSync) pulls right away so syncPull adopts the server notebook, instead of waiting for the 30 s tick.
      describe('takeNotebookCreateConflict', () => {
        const create = (entity: 'NOTEBOOK' | 'TAG', id: number, extra: Record<string, unknown> = {}) => ({
          id, type: 'CREATE' as const, entity, entityId: `tncc-${id}`,
          userId: 'user-1', data: { id: `tncc-${id}`, name: 'N' }, createdAt: Date.now() + id, ...extra,
        });

        beforeEach(() => { takeNotebookCreateConflict(); });

        it('NOTEBOOK CREATE 409 -> true once, then false', async () => {
          mockDb.syncQueue.toArray.mockResolvedValue([create('NOTEBOOK', 1301)]);
          mockApi.post.mockRejectedValue(serverErr(409));

          await syncPush();

          expect(takeNotebookCreateConflict()).toBe(true);
          expect(takeNotebookCreateConflict()).toBe(false);
        });

        it('TAG CREATE 409 -> false', async () => {
          mockDb.syncQueue.toArray.mockResolvedValue([create('TAG', 1302)]);
          mockApi.post.mockRejectedValue(serverErr(409));

          await syncPush();

          expect(takeNotebookCreateConflict()).toBe(false);
        });

        it('NOTEBOOK CREATE 400 -> false', async () => {
          mockDb.syncQueue.toArray.mockResolvedValue([create('NOTEBOOK', 1303)]);
          mockApi.post.mockRejectedValue(serverErr(400));

          await syncPush();

          expect(takeNotebookCreateConflict()).toBe(false);
        });

        it('a NOTEBOOK CREATE already failed -> no POST, false', async () => {
          mockDb.syncQueue.toArray.mockResolvedValue([create('NOTEBOOK', 1304, { status: 'failed' as const })]);
          mockApi.post.mockRejectedValue(serverErr(409));

          await syncPush();

          expect(mockApi.post).not.toHaveBeenCalled();
          expect(takeNotebookCreateConflict()).toBe(false);
        });
      });

      it('R5: a NOTE CREATE takes the notebookId from the current Dexie row (note moved away from the failed notebook)', async () => {
        const nbCreate = {
          id: 1221, type: 'CREATE' as const, entity: 'NOTEBOOK' as const, entityId: 'nb-failed',
          userId: 'user-1', data: { id: 'nb-failed', name: 'New' }, createdAt: 1000, status: 'failed' as const,
        };
        const noteCreate = {
          id: 1222, type: 'CREATE' as const, entity: 'NOTE' as const, entityId: 'q-r5',
          userId: 'user-1', data: { id: 'q-r5', title: 'T', content: '', notebookId: 'nb-failed' }, createdAt: 2000,
        };
        mockDb.syncQueue.toArray.mockResolvedValue([nbCreate, noteCreate]);
        mockDb.syncQueue.count.mockImplementation(async () =>
          [nbCreate, noteCreate].filter((i) => mockDb.syncQueue._filterFn(i)).length);
        mockDb.notes.get.mockResolvedValue({ id: 'q-r5', ownership: 'owned', notebookId: 'nb-other' });
        mockApi.post.mockResolvedValue({ data: {} });

        await syncPush();

        expect(mockApi.post).toHaveBeenCalledWith('/notes', expect.objectContaining({ id: 'q-r5', notebookId: 'nb-other' }));
      });

      it('Q6: if persisting the terminal state throws, the item is retried after the backoff (not stuck at MAX_RETRIES)', async () => {
        vi.useFakeTimers();
        try {
          const item = mk(1201, 'q-q6', { attempts: 4 });
          mockDb.syncQueue.toArray.mockResolvedValue([item]);
          mockDb.syncQueue.update.mockRejectedValueOnce(new Error('idb'));
          mockApi.put.mockRejectedValueOnce(serverErr(500)).mockResolvedValue({ data: {} });

          await syncPush();
          expect(mockApi.put).toHaveBeenCalledTimes(1);

          vi.advanceTimersByTime(10 * 60 * 1000);
          await syncPush();
          expect(mockApi.put).toHaveBeenCalledTimes(2);
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });

  // -----------------------------------------------------------------
  // Transport failure ceiling (fix round 1, finding 2): a persistently
  // transport-failing item never reaches recordFailure, so without this it
  // would head-of-line-block the queue forever with zero backoff and no
  // signal ever reaching the user. Wall-clock elapsed since the FIRST
  // transport failure, not attempt count — see the comment above
  // transportFailureSince in syncService.ts for why.
  // -----------------------------------------------------------------
  describe('transport failure ceiling', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('marks a persistently transport-failing item failed once stuck past the 10-minute ceiling', async () => {
      vi.useFakeTimers();
      const queueItem = {
        id: 950, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-stuck',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-stuck', ownership: 'owned' });
      mockApi.put.mockRejectedValue(new Error('Network Error')); // no `.response`, every call

      // First push establishes the "stuck since" timestamp — not failed yet.
      await syncPush();
      expect(mockDb.syncQueue.update).not.toHaveBeenCalled();

      // Real elapsed time past the ceiling, network still down, push again.
      vi.advanceTimersByTime(10 * 60 * 1000 + 1);
      await syncPush();

      expect(mockDb.syncQueue.update).toHaveBeenCalledWith(950, expect.objectContaining({
        status: 'failed',
        lastError: 'network',
      }));
      // Still never charged against `attempts` — a transport failure is
      // never evidence the payload itself was rejected.
      expect(mockDb.syncQueue.update).not.toHaveBeenCalledWith(950, expect.objectContaining({
        attempts: expect.anything(),
      }));
    });

    it('does not trip the ceiling on a few ordinary blips well under 10 minutes apart', async () => {
      vi.useFakeTimers();
      const queueItem = {
        id: 951, type: 'UPDATE' as const, entity: 'NOTE' as const, entityId: 'note-blip',
        userId: 'user-1', data: { title: 'X' }, createdAt: Date.now(),
      };
      mockDb.syncQueue.toArray.mockResolvedValue([queueItem]);
      mockDb.notes.get.mockResolvedValue({ id: 'note-blip', ownership: 'owned' });
      mockApi.put.mockRejectedValue(new Error('Network Error'));

      await syncPush();
      vi.advanceTimersByTime(30_000); // matches useSync's 30s periodic retry cadence
      await syncPush();
      vi.advanceTimersByTime(30_000);
      await syncPush();

      // A minute of blips is well under the 10-minute ceiling — the item
      // stays completely untouched, exactly like a single blip.
      expect(mockDb.syncQueue.update).not.toHaveBeenCalled();
      expect(mockDb.syncQueue.delete).not.toHaveBeenCalled();
    });
  });
});

// ===================================================================
// First-note race: the pull adopts the server notebook
// ===================================================================
describe('syncPull notebook adoption (first-note race)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest fake: rows of any entity
  type Row = Record<string, any>;

  /** Stateful in-memory stand-in for a Dexie table: only the calls syncPull/syncPush make. */
  const fakeTable = (t: Row, rows: Row[]) => {
    const query = (src: () => Row[]) => {
      const preds: ((r: Row) => boolean)[] = [];
      const q = {
        and: (f: (r: Row) => boolean) => { preds.push(f); return q; },
        filter: (f: (r: Row) => boolean) => { preds.push(f); return q; },
        toArray: async () => src().filter(r => preds.every(p => p(r))).map(r => ({ ...r })),
        count: async () => (await q.toArray()).length,
      };
      return q;
    };
    const find = (k: unknown) => rows.find(r => r.id === k);
    t.where = vi.fn((field: string) => ({
      equals: (v: unknown) => query(() => rows.filter(r => r[field] === v)),
      notEqual: (v: unknown) => query(() => rows.filter(r => r[field] !== v)),
    }));
    t.filter = vi.fn((f: (r: Row) => boolean) => query(() => rows).filter(f));
    t.orderBy = vi.fn((field: string) => query(() => [...rows].sort((a, b) => a[field] - b[field])));
    t.toArray = vi.fn(async () => rows.map(r => ({ ...r })));
    t.count = vi.fn(async () => rows.length);
    t.get = vi.fn(async (k: unknown) => { const r = find(k); return r ? { ...r } : undefined; });
    t.bulkGet = vi.fn(async (ks: unknown[]) => ks.map(k => { const r = find(k); return r ? { ...r } : undefined; }));
    t.update = vi.fn(async (k: unknown, ch: Row) => { const r = find(k); if (!r) return 0; Object.assign(r, ch); return 1; });
    t.delete = vi.fn(async (k: unknown) => { const i = rows.findIndex(r => r.id === k); if (i >= 0) rows.splice(i, 1); });
    t.bulkDelete = vi.fn(async (ks: unknown[]) => { for (const k of ks) { const i = rows.findIndex(r => r.id === k); if (i >= 0) rows.splice(i, 1); } });
    t.bulkPut = vi.fn(async (rs: Row[]) => { for (const r of rs) { const i = rows.findIndex(x => x.id === r.id); if (i >= 0) rows[i] = r; else rows.push(r); } });
    return rows;
  };

  const ts = '2026-01-01T00:00:00.000Z';
  const nb = (id: string, syncStatus?: string) => ({ id, name: 'First Notebook', userId: 'user-1', createdAt: ts, updatedAt: ts, ...(syncStatus ? { syncStatus } : {}) });
  const qItem = (o: Row) => ({ userId: 'user-1', createdAt: 1000, ...o });

  /** Local state of the bug: L + its NOTEBOOK CREATE, note N (+ NOTE CREATE), note M (+ NOTE UPDATE moving it to L). */
  const setup = (opts: { local?: Row; notebookCreate?: Row; server?: Row[] } = {}) => {
    const notebooks = fakeTable(mockDb.notebooks, [opts.local ?? nb('nb-local', 'created')]);
    const notes = fakeTable(mockDb.notes, [
      { id: 'note-n', title: '', content: '', notebookId: 'nb-local', userId: 'user-1', syncStatus: 'created', updatedAt: ts, createdAt: ts, tags: [], attachments: [], isTrashed: false },
      { id: 'note-m', title: 'M', content: '', notebookId: 'nb-local', userId: 'user-1', syncStatus: 'updated', updatedAt: ts, createdAt: ts, tags: [], attachments: [], isTrashed: false },
    ]);
    const queue = fakeTable(mockDb.syncQueue, [
      qItem({ id: 1, type: 'CREATE', entity: 'NOTEBOOK', entityId: 'nb-local', data: { id: 'nb-local', name: 'First Notebook' }, ...opts.notebookCreate }),
      qItem({ id: 2, type: 'CREATE', entity: 'NOTE', entityId: 'note-n', data: { id: 'note-n', title: '', notebookId: 'nb-local' }, createdAt: 2000 }),
      qItem({ id: 3, type: 'UPDATE', entity: 'NOTE', entityId: 'note-m', data: { notebookId: 'nb-local' }, createdAt: 3000 }),
    ]);
    const server = opts.server ?? [nb('nb-server')];
    mockApi.get.mockImplementation((url: string) => Promise.resolve({ data: url === '/notebooks' ? server : [] }));
    return { notebooks, notes, queue };
  };

  const noteN = (notes: Row[]) => notes.find(n => n.id === 'note-n');
  const qData = (queue: Row[], id: number) => queue.find(i => i.id === id)?.data;

  it.each([
    ['a pending NOTEBOOK CREATE', undefined],
    ['a failed NOTEBOOK CREATE (healing existing users)', { status: 'failed', lastError: 'validation' }],
  ])('adopts the server notebook with %s', async (_label, notebookCreate) => {
    const { notebooks, notes, queue } = setup({ notebookCreate });

    await syncPull();

    expect(notebooks.map(n => n.id)).toEqual(['nb-server']);
    expect(notebooks[0].syncStatus).toBe('synced');
    expect(noteN(notes)?.notebookId).toBe('nb-server');
    expect(noteN(notes)?.syncStatus).toBe('created');
    expect(notes.find(n => n.id === 'note-m')?.notebookId).toBe('nb-server');
    expect(qData(queue, 2)).toEqual({ id: 'note-n', title: '', notebookId: 'nb-server' });
    expect(qData(queue, 3)).toEqual({ notebookId: 'nb-server' });
    expect(queue.some(i => i.entity === 'NOTEBOOK')).toBe(false);
    expect(queue.find(i => i.id === 2)).toBeDefined();
  });

  it('moves a queued NOTEBOOK UPDATE of the local notebook to the server one', async () => {
    const { queue } = setup();
    queue.push(qItem({ id: 4, type: 'UPDATE', entity: 'NOTEBOOK', entityId: 'nb-local', data: { name: 'First Notebook' }, createdAt: 4000 }));

    await syncPull();

    expect(queue.find(i => i.id === 4)?.entityId).toBe('nb-server');
    expect(queue.find(i => i.id === 1)).toBeUndefined();
  });

  it.each([
    ['the name differs', { server: [{ ...nb('nb-server'), name: 'Primo Taccuino' }] }],
    ['the local notebook is already synced', { local: nb('nb-local', 'synced') }],
    ['the server lists the local id', { server: [nb('nb-local')] }],
  ])('does not adopt when %s', async (_label, opts) => {
    const { notes, queue } = setup(opts);

    await syncPull();

    expect(noteN(notes)?.notebookId).toBe('nb-local');
    expect(qData(queue, 2)?.notebookId).toBe('nb-local');
    expect(qData(queue, 3)?.notebookId).toBe('nb-local');
    expect(queue.find(i => i.id === 1)).toBeDefined();
  });

  it('keeps db.notes out of the notebooks transaction scope when nothing is adopted', async () => {
    setup({ server: [{ ...nb('nb-server'), name: 'Primo Taccuino' }] });

    await syncPull();

    const notebookTxs = mockDb.transaction.mock.calls.filter(args => args.includes(mockDb.notebooks));
    expect(notebookTxs).toHaveLength(1);
    expect(notebookTxs[0]).not.toContain(mockDb.notes);
  });

  it('runs exactly two notebooks transactions on adoption: picking without db.notes, then repointing with it', async () => {
    setup();

    await syncPull();

    const notebookTxs = mockDb.transaction.mock.calls.filter(args => args.includes(mockDb.notebooks));
    expect(notebookTxs).toHaveLength(2);
    expect(notebookTxs[0]).not.toContain(mockDb.notes);
    expect(notebookTxs[1]).toEqual(expect.arrayContaining([mockDb.notebooks, mockDb.notes, mockDb.syncQueue]));
  });

  /** Runs `hook` right before the adoption transaction (the one whose scope includes db.notes) executes. */
  const beforeAdoptionTx = (hook: () => void) => {
    let done = false;
    mockDb.transaction.mockImplementation(async (...args: unknown[]) => {
      // Once: the later notes pull transaction also has db.notes in scope.
      if (!done && args.includes(mockDb.notebooks) && args.includes(mockDb.notes)) { done = true; hook(); }
      const fn = args[args.length - 1];
      if (typeof fn === 'function') return (fn as () => unknown)();
    });
  };

  it.each([
    ['the local notebook changed since the picking transaction', (nbs: Row[]) => { nbs.find(n => n.id === 'nb-local')!.syncStatus = 'updated'; }],
    ['the server notebook was removed since the picking transaction', (nbs: Row[]) => { nbs.splice(nbs.findIndex(n => n.id === 'nb-server'), 1); }],
  ])('re-check: skips the adoption when %s', async (_label, mutate) => {
    const { notebooks, notes, queue } = setup();
    beforeAdoptionTx(() => mutate(notebooks));

    await syncPull();

    expect(noteN(notes)?.notebookId).toBe('nb-local');
    expect(qData(queue, 2)?.notebookId).toBe('nb-local');
    expect(queue.find(i => i.id === 1)).toMatchObject({ entity: 'NOTEBOOK', type: 'CREATE', entityId: 'nb-local' });
    expect(notebooks.some(n => n.id === 'nb-local')).toBe(true);
  });

  it('does not adopt a server notebook that has a pending local DELETE', async () => {
    const { notebooks, notes, queue } = setup();
    queue.push(qItem({ id: 4, type: 'DELETE', entity: 'NOTEBOOK', entityId: 'nb-server', data: {}, createdAt: 4000 }));

    await syncPull();

    expect(notebooks.some(n => n.id === 'nb-local')).toBe(true);
    expect(noteN(notes)?.notebookId).toBe('nb-local');
    expect(queue.find(i => i.id === 1)).toBeDefined();
    expect(queue.find(i => i.id === 4)).toBeDefined();
  });

  it('does not adopt a server notebook that was renamed locally', async () => {
    const { notebooks, notes, queue } = setup();
    notebooks.push({ ...nb('nb-server', 'updated'), name: 'Archive' });
    queue.push(qItem({ id: 4, type: 'UPDATE', entity: 'NOTEBOOK', entityId: 'nb-server', data: { name: 'Archive' }, createdAt: 4000 }));

    await syncPull();

    expect(notebooks.some(n => n.id === 'nb-local')).toBe(true);
    expect(noteN(notes)?.notebookId).toBe('nb-local');
    expect(queue.find(i => i.id === 1)).toBeDefined();
    expect(queue.find(i => i.id === 4)).toMatchObject({ entityId: 'nb-server', data: { name: 'Archive' } });
  });

  it('after the pull the note CREATE is pushed to the server notebook, not blocked (L6)', async () => {
    const { queue } = setup({ notebookCreate: { status: 'failed', lastError: 'validation' } });
    mockApi.post.mockResolvedValue({ data: {} });

    await syncPull();
    await syncPush();

    expect(mockApi.post).toHaveBeenCalledWith('/notes', expect.objectContaining({ title: '', notebookId: 'nb-server', id: 'note-n' }));
    expect(mockApi.post).not.toHaveBeenCalledWith('/notebooks', expect.anything());
    expect(queue.find(i => i.id === 2)).toBeUndefined();
  });
});

// A pull prunes local 'synced' rows the server snapshot lacks. A CREATE pushed after the server built the
// snapshot but marked synced before the pull's transaction reads Dexie must not be taken for a remote delete.
// The push stamps syncedAtMs on the row (persisted, so a push from another tab counts too); the pull spares a row
// stamped at or after the moment it asked the server for its snapshot.
describe('syncPull does not prune rows pushed during the pull', () => {
  // Strictly ticking clock: the stamp and the pull's start are compared in ms, and two calls in one ms must not tie.
  let clock = Date.now();
  beforeEach(() => { vi.spyOn(Date, 'now').mockImplementation(() => ++clock); });
  afterEach(() => { vi.mocked(Date.now).mockRestore(); });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest fake: rows of any entity
  type Row = Record<string, any>;

  /** Stateful in-memory stand-in for a Dexie table: only the calls syncPull/syncPush make. */
  const fakeTable = (t: Row, rows: Row[]) => {
    const query = (src: () => Row[]) => {
      const preds: ((r: Row) => boolean)[] = [];
      const hits = () => src().filter(r => preds.every(p => p(r)));
      const q = {
        and: (f: (r: Row) => boolean) => { preds.push(f); return q; },
        filter: (f: (r: Row) => boolean) => { preds.push(f); return q; },
        toArray: async () => hits().map(r => ({ ...r })),
        count: async () => hits().length,
        delete: async () => { for (const r of hits()) rows.splice(rows.indexOf(r), 1); },
      };
      return q;
    };
    const find = (k: unknown) => rows.find(r => r.id === k);
    t.where = vi.fn((field: string) => ({
      equals: (v: unknown) => query(() => rows.filter(r => r[field] === v)),
      notEqual: (v: unknown) => query(() => rows.filter(r => r[field] !== v)),
    }));
    t.filter = vi.fn((f: (r: Row) => boolean) => query(() => rows).filter(f));
    t.orderBy = vi.fn((field: string) => query(() => [...rows].sort((a, b) => a[field] - b[field])));
    t.toArray = vi.fn(async () => rows.map(r => ({ ...r })));
    t.get = vi.fn(async (k: unknown) => { const r = find(k); return r ? { ...r } : undefined; });
    t.bulkGet = vi.fn(async (ks: unknown[]) => ks.map(k => { const r = find(k); return r ? { ...r } : undefined; }));
    // Same stamping as the DBCore middleware (lib/syncStamp.ts): the app writes 'synced' rows through it.
    t.update = vi.fn(async (k: unknown, ch: Row) => { const r = find(k); if (!r) return 0; Object.assign(r, stampSyncedValues([{ ...r, ...ch }], () => ch, Date.now())[0]); return 1; });
    t.delete = vi.fn(async (k: unknown) => { const i = rows.findIndex(r => r.id === k); if (i >= 0) rows.splice(i, 1); });
    t.bulkDelete = vi.fn(async (ks: unknown[]) => { for (const k of ks) { const i = rows.findIndex(r => r.id === k); if (i >= 0) rows.splice(i, 1); } });
    t.bulkPut = vi.fn(async (rs: Row[]) => { for (const r of stampSyncedValues(rs, () => undefined, Date.now())) { const i = rows.findIndex(x => x.id === r.id); if (i >= 0) rows[i] = r; else rows.push(r); } });
    t.put = vi.fn(async (row: Row) => { const r = stampSyncedValues([row], () => undefined, Date.now())[0]; const i = rows.findIndex(x => x.id === r.id); if (i >= 0) rows[i] = r; else rows.push(r); });
    return rows;
  };

  const TABLES = ['notes', 'notebooks', 'tags', 'taskLists', 'taskItems', 'kanbanBoards', 'kanbanColumns', 'kanbanCards', 'syncQueue'] as const;
  const old = '2026-01-01T00:00:00.000Z';
  let seq = 0;
  const uid = (p: string) => `${p}-pullguard-${++seq}`;

  interface Case {
    label: string;
    table: (typeof TABLES)[number];
    entity: string;
    /** The pull GET held open while the push runs. */
    holdUrl: (id: string) => string;
    /** Server responses by url; the held url answers with its entry once released, everything else with []. */
    server: (id: string) => Record<string, unknown>;
    /** Local rows by table (the target row is created with syncStatus 'created'). */
    rows: (id: string) => Partial<Record<(typeof TABLES)[number], Row[]>>;
    data: (id: string) => Row;
  }

  const board = (id: string) => ({ id, title: 'B', ownerId: 'user-1', viewerId: 'user-1', ownership: 'owned', columnCount: 0, cardCount: 0, createdAt: old, updatedAt: old });
  const synced = (r: Row) => ({ ...r, syncStatus: 'synced' });
  // The board a column/card case hangs on: one per child id, so each test has its own board detail GET.
  const boardOf = (id: string) => `kb-of-${id}`;

  const cases: Case[] = [
    {
      label: 'notes', table: 'notes', entity: 'NOTE',
      holdUrl: () => '/notes?includeTrashed=true&all=1', server: () => ({}),
      rows: id => ({ notes: [{ id, title: 'N', content: '', notebookId: 'nb-x', userId: 'user-1', ownership: 'owned', updatedAt: old, createdAt: old, tags: [], attachments: [], isTrashed: false, syncStatus: 'created' }] }),
      data: id => ({ id, title: 'N', notebookId: 'nb-x' }),
    },
    {
      label: 'notebooks', table: 'notebooks', entity: 'NOTEBOOK',
      holdUrl: () => '/notebooks', server: () => ({}),
      rows: id => ({ notebooks: [{ id, name: `Name ${id}`, userId: 'user-1', createdAt: old, updatedAt: old, syncStatus: 'created' }] }),
      data: id => ({ id, name: `Name ${id}` }),
    },
    {
      label: 'tags', table: 'tags', entity: 'TAG',
      holdUrl: () => '/tags', server: () => ({}),
      rows: id => ({ tags: [{ id, name: `Tag ${id}`, userId: 'user-1', syncStatus: 'created' }] }),
      data: id => ({ id, name: `Tag ${id}` }),
    },
    {
      label: 'task lists', table: 'taskLists', entity: 'TASK_LIST',
      holdUrl: () => '/tasklists', server: () => ({}),
      rows: id => ({
        taskLists: [{ id, title: 'L', userId: 'user-1', ownership: 'owned', updatedAt: old, createdAt: old, syncStatus: 'created' }],
        taskItems: [{ id: `${id}-item`, taskListId: id, text: 'x', syncStatus: 'synced' }],
      }),
      data: () => ({ title: 'L' }),
    },
    {
      label: 'owned boards', table: 'kanbanBoards', entity: 'KANBAN_BOARD',
      holdUrl: () => '/kanban/boards', server: () => ({}),
      rows: id => ({ kanbanBoards: [{ ...board(id), syncStatus: 'created' }] }),
      data: () => ({ title: 'B' }),
    },
    {
      label: 'columns', table: 'kanbanColumns', entity: 'KANBAN_COLUMN',
      holdUrl: id => `/kanban/boards/${boardOf(id)}`,
      server: id => ({ '/kanban/boards': [board(boardOf(id))], [`/kanban/boards/${boardOf(id)}`]: { ...board(boardOf(id)), columns: [] } }),
      rows: id => ({
        kanbanBoards: [synced(board(boardOf(id)))],
        kanbanColumns: [{ id, title: 'C', position: 0, boardId: boardOf(id), isCompleted: false, syncStatus: 'created' }],
      }),
      data: id => ({ boardId: boardOf(id), title: 'C', position: 0 }),
    },
    {
      label: 'cards', table: 'kanbanCards', entity: 'KANBAN_CARD',
      holdUrl: id => `/kanban/boards/${boardOf(id)}`,
      server: id => ({
        '/kanban/boards': [board(boardOf(id))],
        [`/kanban/boards/${boardOf(id)}`]: { ...board(boardOf(id)), columns: [{ id: `${id}-col`, title: 'C', position: 0, isCompleted: false, cards: [] }] },
      }),
      rows: id => ({
        kanbanBoards: [synced(board(boardOf(id)))],
        kanbanColumns: [{ id: `${id}-col`, title: 'C', position: 0, boardId: boardOf(id), isCompleted: false, syncStatus: 'synced' }],
        kanbanCards: [{ id, title: 'K', boardId: boardOf(id), columnId: `${id}-col`, position: 0, updatedAt: old, createdAt: old, syncStatus: 'created' }],
      }),
      data: id => ({ columnId: `${id}-col`, title: 'K', position: 0 }),
    },
  ];

  /** Fresh fake DB, server answers and a queued CREATE of the case's row; `hold` gates the case's GET. */
  // Queue item ids key the module's backoff map, which outlives a test: never reuse one from another test.
  const qid = () => 900000 + ++seq;
  const arm = (c: Case, id: string, opts: { hold: boolean; queued?: Row; server?: (base: Record<string, unknown>) => Record<string, unknown> } = { hold: true }) => {
    const rows: Record<string, Row[]> = {};
    const seed = c.rows(id);
    for (const k of TABLES) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Vitest fake: dynamic table access by key
      rows[k] = fakeTable((mockDb as Record<string, any>)[k], [...(seed[k] ?? [])]);
    }
    rows.syncQueue.push(opts.queued ?? { id: qid(), userId: 'user-1', createdAt: Date.now(), type: 'CREATE', entity: c.entity, entityId: id, data: c.data(id) });
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const server = opts.server ? opts.server(c.server(id)) : c.server(id);
    const heldUrl = c.holdUrl(id);
    mockApi.get.mockImplementation((url: string) => {
      const res = Promise.resolve({ data: server[url] ?? [] });
      return opts.hold && url === heldUrl ? gate.then(() => res) : res;
    });
    mockApi.post.mockResolvedValue({ data: {} });
    return { rows, release, heldUrl, has: () => rows[c.table].some(r => r.id === id) };
  };

  it.each(cases)('$label: a row pushed while the pull GET is in flight survives that pull', async (c) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id);

    const pull = syncPull();
    await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
    expect(await syncPush()).toBe(true);
    expect(a.rows[c.table].find(r => r.id === id)?.syncStatus).toBe('synced'); // precondition of the race
    a.release();
    await pull;

    expect(a.has()).toBe(true);
  });

  it.each(cases)('$label: a row pushed before the pull started and missing from the server is deleted', async (c) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id, { hold: false });

    expect(await syncPush()).toBe(true);
    expect(a.rows[c.table].find(r => r.id === id)?.syncStatus).toBe('synced');
    await syncPull();

    expect(a.has()).toBe(false);
  });

  it.each(cases)('$label: the next pull, started after the push, deletes the row still missing from the server', async (c) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id);

    const pull = syncPull();
    await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
    await syncPush();
    a.release();
    await pull;
    expect(a.has()).toBe(true);

    await syncPull();

    expect(a.has()).toBe(false);
  });

  it.each(cases)('$label: the push stamps syncedAtMs together with syncStatus', async (c) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id, { hold: false });
    const before = Date.now();

    expect(await syncPush()).toBe(true);

    const row = a.rows[c.table].find(r => r.id === id)!;
    expect(row.syncStatus).toBe('synced');
    expect(row.syncedAtMs).toBeGreaterThan(before);
  });

  // Another tab shares the IndexedDB but not this module's memory: only what it writes to Dexie can protect the row.
  it.each(cases)('$label: a row another tab marked synced during the pull survives that pull', async (c) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id);

    const pull = syncPull();
    await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
    Object.assign(a.rows[c.table].find(r => r.id === id)!, { syncStatus: 'synced', syncedAtMs: Date.now() });
    a.release();
    await pull;

    expect(a.has()).toBe(true);
  });

  const unstamped = cases.flatMap(c => [
    { name: `${c.label}: no stamp`, c, stamped: false },
    { name: `${c.label}: a stamp from before the pull`, c, stamped: true },
  ]);
  it.each(unstamped)('$name: a synced row missing from the server is still deleted', async ({ c, stamped }) => {
    const id = uid(c.label.replace(' ', '-'));
    const a = arm(c, id, { hold: false });
    Object.assign(a.rows[c.table].find(r => r.id === id)!, { syncStatus: 'synced', ...(stamped ? { syncedAtMs: Date.now() } : {}) });

    await syncPull();

    expect(a.has()).toBe(false);
  });

  // contentVersion alone would call the board done: a spared row must make the next pull fetch its details again.
  describe('board details after a spared row', () => {
    const detailCases = cases.filter(c => c.label === 'columns' || c.label === 'cards');
    const listed = (base: Record<string, unknown>, id: string) => ({ ...base, '/kanban/boards': [{ ...board(boardOf(id)), contentVersion: 'v1', columnCount: 1 }] });
    const detailGets = (url: string) => mockApi.get.mock.calls.filter(([u]) => u === url).length;

    it.each(detailCases)('$label: the next pull fetches the board details again and prunes the row then', async (c) => {
      const id = uid(c.label);
      const a = arm(c, id, { hold: true, server: base => listed(base, id) });

      const pull = syncPull();
      await vi.waitFor(() => expect(detailGets(a.heldUrl)).toBe(1));
      Object.assign(a.rows[c.table].find(r => r.id === id)!, { syncStatus: 'synced', syncedAtMs: Date.now() });
      a.release();
      await pull;
      expect(a.has()).toBe(true);

      await syncPull();

      expect(detailGets(a.heldUrl)).toBe(2);
      expect(a.has()).toBe(false);
    });

    it.each(detailCases)('$label: a pull that spared nothing does not fetch unchanged board details again', async (c) => {
      const id = uid(c.label);
      const a = arm(c, id, { hold: false, server: base => listed(base, id) });

      await syncPull();
      await syncPull();

      expect(detailGets(a.heldUrl)).toBe(1);
    });
  });

  it('a task list that survives the pull keeps its items', async () => {
    const c = cases.find(x => x.label === 'task lists')!;
    const id = uid('tl-items');
    const a = arm(c, id);

    const pull = syncPull();
    await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
    await syncPush();
    a.release();
    await pull;

    expect(a.rows.taskItems.some(i => i.taskListId === id)).toBe(true);
  });

  it('a task list pruned by a later pull takes its items with it', async () => {
    const c = cases.find(x => x.label === 'task lists')!;
    const id = uid('tl-cascade');
    const a = arm(c, id, { hold: false });

    await syncPush();
    await syncPull();

    expect(a.rows.taskItems.some(i => i.taskListId === id)).toBe(false);
  });

  it('a NOTE UPDATE that fails with 404 during the pull does not spare the note', async () => {
    const c = cases[0];
    const id = uid('note-update-404');
    const a = arm(c, id, {
      hold: true,
      queued: { id: qid(), userId: 'user-1', createdAt: Date.now(), type: 'UPDATE', entity: 'NOTE', entityId: id, data: { title: 'T' } },
    });
    a.rows.notes[0].syncStatus = 'synced';
    mockApi.put.mockRejectedValue({ response: { status: 404 } });

    const pull = syncPull();
    await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
    expect(await syncPush()).toBe(false);
    a.release();
    await pull;

    expect(a.has()).toBe(false);
  });

  // The stamp belongs to the Dexie layer (a DBCore middleware): any writer of a 'synced' row leaves it, so a pull
  // can tell "missing because the snapshot is older" from "deleted on the server" whoever wrote the row.
  describe('the stamp comes from every writer of a synced row', () => {
    const byLabel = (l: string) => cases.find(c => c.label === l)!;
    const rowOf = (a: ReturnType<typeof arm>, c: Case, id: string) => a.rows[c.table].find(r => r.id === id)!;

    // gap 1: SSE echo / board refetch put whole rows 'synced' without a stamp
    it('cards: an SSE-style put of the synced card during the board GET keeps it through that pull', async () => {
      const c = byLabel('cards');
      const id = uid('card-sse');
      const a = arm(c, id);

      const pull = syncPull();
      await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
      // updatedAt past the queue item: the push's own settle check skips the card, so only this put can protect it.
      await mockDb.kanbanCards.put({ ...rowOf(a, c, id), updatedAt: new Date(Date.now() + 60_000).toISOString(), syncStatus: 'synced' });
      expect(await syncPush()).toBe(true);
      a.release();
      await pull;

      expect(a.has()).toBe(true);
    });

    it('columns: a refetch-style put after the push keeps the column through the pull', async () => {
      const c = byLabel('columns');
      const id = uid('col-refetch');
      const a = arm(c, id);

      const pull = syncPull();
      await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
      expect(await syncPush()).toBe(true);
      const { syncedAtMs: dropped, ...fresh } = rowOf(a, c, id); // a refetch writes the server shape: no stamp
      expect(dropped).toEqual(expect.any(Number)); // precondition: the push stamped it, so this put really erases one
      await mockDb.kanbanColumns.put({ ...fresh, syncStatus: 'synced' });
      a.release();
      await pull;

      expect(a.has()).toBe(true);
    });

    // gap 2: a faster pull's bulkPut must not erase the stamp a slower, older pull relies on
    it('an older pull does not prune a row a newer pull has just rewritten', async () => {
      const c = byLabel('notebooks');
      const id = uid('nb-overlap');
      const a = arm(c, id, { hold: false });
      const server = { id, name: `Name ${id}`, userId: 'user-1', createdAt: old, updatedAt: old };
      let onServer = true;
      let notebookGets = 0;
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      mockApi.get.mockImplementation((url: string) => {
        if (url !== '/notebooks') return Promise.resolve({ data: [] });
        // The first GET is the old snapshot, held; later ones see the server as it is now.
        return ++notebookGets === 1 ? gate.then(() => ({ data: [] })) : Promise.resolve({ data: onServer ? [server] : [] });
      });

      const pullA = syncPull();
      await vi.waitFor(() => expect(notebookGets).toBe(1));
      expect(await syncPush()).toBe(true);
      await syncPull(); // pull B: fresh snapshot with the row, rewrites it
      expect(a.has()).toBe(true);
      release();
      await pullA;

      expect(a.has()).toBe(true);

      onServer = false; // deleted on the server: a pull that starts after the last write prunes it
      await syncPull();
      expect(a.has()).toBe(false);
    });

    // gap 3: the other writers of 'synced'
    it('revertRejectedNoteMove leaves a stamp', async () => {
      const c = byLabel('notes');
      const id = uid('note-revert');
      const a = arm(c, id, {
        hold: false,
        queued: { id: qid(), userId: 'user-1', createdAt: Date.now(), type: 'UPDATE', entity: 'NOTE', entityId: id, data: { notebookId: 'nb-deleted' } },
        server: base => ({ ...base, [`/notes/${id}`]: { id, notebookId: 'nb-server' } }),
      });
      Object.assign(rowOf(a, c, id), { syncStatus: 'updated', notebookId: 'nb-deleted' });
      mockApi.put.mockRejectedValue({ response: { status: 404, data: { message: 'errors.notebooks.notFound' } } });

      await syncPush();

      const row = rowOf(a, c, id);
      expect(row).toMatchObject({ notebookId: 'nb-server', syncStatus: 'synced' });
      expect(row.syncedAtMs).toEqual(expect.any(Number));
    });

    it('handleContentDeferred leaves a stamp', async () => {
      const c = byLabel('notes');
      const id = uid('note-deferred');
      const a = arm(c, id, {
        hold: false,
        queued: { id: qid(), userId: 'user-1', createdAt: Date.now(), type: 'UPDATE', entity: 'NOTE', entityId: id, data: { content: '<p>device</p>' } },
        server: base => ({ ...base, [`/notes/${id}`]: { id, content: '<p>server</p>' } }),
      });
      // updatedAt past the queue item: only handleContentDeferred (not the push settle check) marks the note synced.
      Object.assign(rowOf(a, c, id), { syncStatus: 'updated', content: '<p>device</p>', updatedAt: new Date(Date.now() + 60_000).toISOString() });
      mockApi.put.mockResolvedValue({ data: { contentDeferred: true } });

      await syncPush();
      await vi.waitFor(() => expect(rowOf(a, c, id).syncStatus).toBe('synced'));

      expect(rowOf(a, c, id).content).toBe('<p>server</p>');
      expect(rowOf(a, c, id).syncedAtMs).toEqual(expect.any(Number));
    });

    // gap 4: a clock stepped back leaves stamps in the future
    it('a stamp in the future (clock stepped back) does not spare a missing row', async () => {
      const c = byLabel('notebooks');
      const id = uid('nb-future');
      const a = arm(c, id, { hold: false });
      Object.assign(rowOf(a, c, id), { syncStatus: 'synced', syncedAtMs: Date.now() + 3_600_000 });

      await syncPull();

      expect(a.has()).toBe(false);
    });

    it('a stamp equal to the pull start is spared', async () => {
      const c = byLabel('notebooks');
      const id = uid('nb-tie');
      const a = arm(c, id, { hold: false });
      const T = Date.now() + 1000;
      Object.assign(rowOf(a, c, id), { syncStatus: 'synced', syncedAtMs: T });
      const tick = vi.mocked(Date.now).getMockImplementation()!;
      vi.mocked(Date.now).mockImplementation(() => T);
      try {
        await syncPull();
      } finally {
        vi.mocked(Date.now).mockImplementation(tick);
      }

      expect(a.has()).toBe(true);
    });

    it('an update of other fields of a synced row does not delay its prune', async () => {
      const c = byLabel('notebooks');
      const id = uid('nb-rename');
      const a = arm(c, id, { hold: true });
      Object.assign(rowOf(a, c, id), { syncStatus: 'synced', syncedAtMs: Date.now() });

      const pull = syncPull();
      await vi.waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(a.heldUrl));
      await mockDb.notebooks.update(id, { name: 'renamed' }); // no syncStatus in the change: keeps the old stamp
      a.release();
      await pull;

      expect(a.has()).toBe(false);
    });

    it('rows a pull wrote itself do not make a later pull refetch the board details', async () => {
      const c = byLabel('cards');
      const id = uid('card-selfwrite');
      const listed = (v: string) => [{ ...board(boardOf(id)), contentVersion: v, columnCount: 1 }];
      const detail = (cards: Row[]) => ({ ...board(boardOf(id)), columns: [{ id: `${id}-col`, title: 'C', position: 0, isCompleted: false, cards }] });
      const a = arm(c, id, { hold: false });
      const url = a.heldUrl;
      let version = 'v1';
      let cards: Row[] = [{ id, title: 'K', columnId: `${id}-col`, position: 0, updatedAt: old, createdAt: old }];
      mockApi.get.mockImplementation((u: string) => Promise.resolve({
        data: u === '/kanban/boards' ? listed(version) : u === url ? detail(cards) : [],
      }));
      const gets = () => mockApi.get.mock.calls.filter(([u]) => u === url).length;
      a.rows.kanbanCards.length = 0; // pull 1 writes the card itself

      await syncPull();
      expect(a.rows.kanbanCards.some(r => r.id === id)).toBe(true);
      version = 'v2'; cards = []; // deleted on the server, board version moved
      await syncPull(); // not spared: the card's stamp is older than this pull
      expect(a.rows.kanbanCards.some(r => r.id === id)).toBe(false);
      await syncPull(); // nothing was spared: unchanged version and age => no details GET

      expect(gets()).toBe(2);
    });
  });
});
