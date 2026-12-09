import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Task 5 (offline-first mutations): syncPush's onSuccess-only invalidation
// leaves the kanban board query showing the pre-push server snapshot after a
// reconnect (refetchOnReconnect fires before the 30s sync tick). useSync must
// invalidate the kanban queries itself, once syncPush has actually completed
// AND actually pushed something — never on an empty/offline/no-op tick.
// ---------------------------------------------------------------------------

const { mockQueryClient, mockSyncPush, mockSyncPull, mockTakeConflict } = vi.hoisted(() => ({
  mockQueryClient: { invalidateQueries: vi.fn() },
  mockSyncPush: vi.fn(),
  mockSyncPull: vi.fn(),
  mockTakeConflict: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => mockQueryClient }));
vi.mock('dexie-react-hooks', () => ({ useLiveQuery: () => 1 })); // pendingCount = 1 (truthy) fires the push effect
vi.mock('../../lib/db', () => ({ db: { syncQueue: { count: vi.fn().mockResolvedValue(1) } } }));
vi.mock('../../store/authStore', () => ({ useAuthStore: () => ({ token: 'test-token' }) }));
vi.mock('../../features/sync/syncService', () => ({
  syncPush: mockSyncPush,
  syncPull: mockSyncPull,
  takeNotebookCreateConflict: mockTakeConflict,
}));

import { useSync } from '../useSync';

beforeEach(() => {
  vi.clearAllMocks();
  mockSyncPull.mockResolvedValue(undefined);
  mockTakeConflict.mockReset();
  mockTakeConflict.mockReturnValue(false);
});

describe('useSync — post-push kanban invalidation', () => {
  it('invalidates the kanban queries once syncPush resolves having pushed something', async () => {
    mockSyncPush.mockResolvedValue(true);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['kanban-boards'] });
      expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['kanban-board'] });
    });
  });

  it('does NOT invalidate anything when syncPush pushed nothing (empty queue, offline guard, or in-flight run)', async () => {
    mockSyncPush.mockResolvedValue(false);

    renderHook(() => useSync());

    // Let both effects' async work settle before asserting the negative.
    await waitFor(() => expect(mockSyncPush).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockQueryClient.invalidateQueries).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// First-note race: a NOTEBOOK CREATE 409 is fixed by the adoption inside syncPull.
// pushAndInvalidate must pull right away and push again, not wait for the 30 s tick.
// The mount runs two pushAndInvalidate (count effect + periodic effect) and one
// periodic pull, so counts below are that baseline (1 pull, 2 pushes) plus the extras.
// ---------------------------------------------------------------------------
describe('useSync — immediate pull after a notebook create conflict', () => {
  const order = (fn: typeof mockSyncPush) => fn.mock.invocationCallOrder;

  beforeEach(() => {
    mockSyncPush.mockResolvedValue(false);
  });

  it('pulls then pushes again when the conflict flag is set', async () => {
    mockTakeConflict.mockReturnValue(true); // both mount-time pushAndInvalidate calls see it

    renderHook(() => useSync());

    await waitFor(() => expect(mockSyncPull).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(mockSyncPush).toHaveBeenCalledTimes(4));
    expect(Math.max(...order(mockSyncPull))).toBeLessThan(Math.max(...order(mockSyncPush)));
  });

  it('does not pull again when the flag is not set', async () => {
    renderHook(() => useSync());

    await waitFor(() => expect(mockSyncPush).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockSyncPull).toHaveBeenCalledTimes(1);
    expect(mockSyncPush).toHaveBeenCalledTimes(2);
  });

  it('flag true then false -> exactly one extra pull', async () => {
    mockTakeConflict.mockReturnValueOnce(true).mockReturnValue(false);

    renderHook(() => useSync());

    await waitFor(() => expect(mockSyncPush).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockSyncPull).toHaveBeenCalledTimes(2);
    expect(mockSyncPush).toHaveBeenCalledTimes(3);
  });

  it('waits for the in-flight mount pull before the conflict pull', async () => {
    let resolveMount!: () => void;
    mockSyncPull.mockReturnValueOnce(new Promise<undefined>((resolve) => { resolveMount = () => resolve(undefined); }));
    mockTakeConflict.mockReturnValueOnce(true).mockReturnValue(false);

    renderHook(() => useSync());

    await waitFor(() => expect(mockTakeConflict).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockSyncPull).toHaveBeenCalledTimes(1); // only the pending mount pull

    resolveMount();
    await waitFor(() => expect(mockSyncPull).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mockSyncPull).toHaveBeenCalledTimes(2);
  });

  it('invalidates the kanban queries when only the second push pushed something', async () => {
    let resolveMount!: () => void;
    mockSyncPull.mockReturnValueOnce(new Promise<undefined>((resolve) => { resolveMount = () => resolve(undefined); }));
    mockTakeConflict.mockReturnValueOnce(true).mockReturnValue(false);
    // Only a push issued after the conflict pull (2nd syncPull call) reports work; the mount/periodic pushes run before it.
    mockSyncPush.mockImplementation(async () => mockSyncPull.mock.calls.length >= 2);

    renderHook(() => useSync());
    await waitFor(() => expect(mockTakeConflict).toHaveBeenCalled());
    expect(mockQueryClient.invalidateQueries).not.toHaveBeenCalled();
    resolveMount();

    await waitFor(() => expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['kanban-boards'] }));
  });
});

// ---------------------------------------------------------------------------
// Task 6 fix round 1 (finding 2): syncPull can delete a board from Dexie (no
// longer on the server, or share revoked) while a tab is already mounted on
// it. Nothing else invalidates that board's query on a pure prune — no queue
// item is pushed, so pushAndInvalidate never fires for it — so useSync must
// invalidate each pruned board's own query off syncPull's return value.
// ---------------------------------------------------------------------------
describe('useSync — post-pull kanban invalidation', () => {
  it('invalidates each board query syncPull reports as pruned', async () => {
    mockSyncPull.mockResolvedValue(['board-a', 'board-b']);
    mockSyncPush.mockResolvedValue(false);

    renderHook(() => useSync());

    await waitFor(() => {
      expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['kanban-board', 'board-a'] });
      expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['kanban-board', 'board-b'] });
    });
  });

  it('invalidates nothing when syncPull prunes no boards', async () => {
    mockSyncPull.mockResolvedValue([]);
    mockSyncPush.mockResolvedValue(false);

    renderHook(() => useSync());

    await waitFor(() => expect(mockSyncPull).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockQueryClient.invalidateQueries).not.toHaveBeenCalled();
  });
});
