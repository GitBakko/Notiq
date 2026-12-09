import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import toast from 'react-hot-toast';
import VersionHistoryModal from '../VersionHistoryModal';

const restoreNoteVersion = vi.fn();

vi.mock('../noteService', () => ({
  getNoteVersions: () => Promise.resolve([
    { id: 'v1', content: '{}', createdAt: '2026-01-01T00:00:00Z' },
    { id: 'v2', content: 'nv3.1.aaa.bbb', createdAt: '2026-01-02T00:00:00Z' },
  ]),
  restoreNoteVersion: (...a: unknown[]) => restoreNoteVersion(...a),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../hooks/useFocusTrap', () => ({ useFocusTrap: () => undefined }));
vi.mock('../../../components/ui/ConfirmDialog', () => ({
  ConfirmDialog: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) =>
    isOpen ? <button data-testid="confirm" onClick={onConfirm} /> : null,
}));

async function triggerRestore(onRestored: () => void = vi.fn()) {
  render(<VersionHistoryModal noteId="n1" onClose={vi.fn()} onRestored={onRestored} />);
  const btn = await screen.findByText('notes.versions.restore');
  fireEvent.click(btn);
  fireEvent.click(await screen.findByTestId('confirm'));
}

describe('VersionHistoryModal restore errors', () => {
  beforeEach(() => vi.clearAllMocks());

  it('liveDocStale -> error toast, no success toast, onRestored once', async () => {
    restoreNoteVersion.mockResolvedValue({ ok: true, liveDocStale: true });
    const onRestored = vi.fn();
    await triggerRestore(onRestored);
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith('notes.versions.restoredLiveStale');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('plain ok -> success toast, no error toast, onRestored once', async () => {
    restoreNoteVersion.mockResolvedValue({ ok: true });
    const onRestored = vi.fn();
    await triggerRestore(onRestored);
    await waitFor(() => expect(onRestored).toHaveBeenCalledTimes(1));
    expect(toast.success).toHaveBeenCalledWith('notes.versions.restored');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reject -> onRestored not called', async () => {
    restoreNoteVersion.mockRejectedValue({ response: { status: 500, data: { message: 'x' } } });
    const onRestored = vi.fn();
    await triggerRestore(onRestored);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('notes.versions.restoreFailed'));
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('422 restoreUnsupportedLive -> specific toast', async () => {
    restoreNoteVersion.mockRejectedValue({ response: { status: 422, data: { message: 'errors.notes.restoreUnsupportedLive' } } });
    await triggerRestore();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('errors.notes.restoreUnsupportedLive'));
  });

  it('hides nv3. versions', async () => {
    render(<VersionHistoryModal noteId="n1" onClose={vi.fn()} onRestored={vi.fn()} />);
    expect(await screen.findAllByText('notes.versions.restore')).toHaveLength(1);
  });

  it.each([
    [409, 'errors.notes.restoreConflict'],
    [422, 'errors.vault.plaintextRequired'],
    [422, 'errors.vault.stale'],
  ])('%i %s -> translated toast', async (status, message) => {
    restoreNoteVersion.mockRejectedValue({ response: { status, data: { message } } });
    await triggerRestore();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
  });

  it('other error -> generic toast', async () => {
    restoreNoteVersion.mockRejectedValue({ response: { status: 500, data: { message: 'x' } } });
    await triggerRestore();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('notes.versions.restoreFailed'));
  });
});
