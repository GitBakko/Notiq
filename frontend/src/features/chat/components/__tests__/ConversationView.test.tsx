import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockGetMessages, mockUpload, mockOn, mockOff, mockToast } = vi.hoisted(() => ({
  mockGetMessages: vi.fn(),
  mockUpload: vi.fn(),
  mockOn: vi.fn(),
  mockOff: vi.fn(),
  mockToast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('react-hot-toast', () => ({ default: mockToast }));
vi.mock('../../chatService', () => ({
  getMessages: mockGetMessages,
  getConversations: vi.fn().mockResolvedValue([]),
  searchMessages: vi.fn().mockResolvedValue([]),
  uploadChatFile: mockUpload,
}));
vi.mock('../../ChatContext', () => ({
  useChatContext: () => ({ isConnected: true, send: vi.fn(), on: mockOn, off: mockOff, setActiveConversationId: vi.fn() }),
}));
vi.mock('../../../../store/authStore', () => ({
  useAuthStore: (sel: (s: unknown) => unknown) => sel({ user: { id: 'u-1', name: 'Alice', email: 'a@example.com' } }),
}));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../MessageBubble', () => ({ default: ({ message }: { message: { content: string } }) => <div>{message.content}</div> }));
vi.mock('../MessageInput', () => ({
  default: ({ onSendFile }: { onSendFile: (f: File, m: string) => void }) => (
    <button onClick={() => onSendFile(new File(['x'], 'a.txt'), '')}>send-file</button>
  ),
}));
vi.mock('../ReactionPicker', () => ({ default: () => null }));
vi.mock('../EmojiPicker', () => ({ default: () => null }));

import ConversationView from '../ConversationView';

const sender = { id: 'u-2', name: 'Bob', email: 'b@example.com', avatarUrl: null, color: null };
const msg = (i: number) => ({
  id: `dm-${i}`, conversationId: 'conv-1', senderId: 'u-2', sender, content: `message ${i}`,
  replyTo: null, reactions: [], files: [], editedAt: null, isDeleted: false,
  createdAt: new Date(Date.UTC(2026, 8, 29, 10, 0, 0, i)).toISOString(),
});
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => msg(from + k));

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ConversationView conversationId="conv-1" onBack={() => {}} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

const errorHandler = () => {
  const call = mockOn.mock.calls.find(c => c[0] === 'error');
  return call?.[1] as ((e: { type: string; message?: unknown }) => void) | undefined;
};

describe('ConversationView — WS error event', () => {
  beforeEach(() => { mockGetMessages.mockResolvedValue([]); });

  it.each(['errors.chat.blocked', 'errors.chat.notParticipant'])('shows %s', async (key) => {
    renderView();
    await waitFor(() => expect(errorHandler()).toBeDefined());
    errorHandler()!({ type: 'error', message: key });
    expect(mockToast.error).toHaveBeenCalledWith(key);
  });

  it.each(['errors.common.internalError', 'boom raw server text'])('falls back to generic for %s', async (raw) => {
    renderView();
    await waitFor(() => expect(errorHandler()).toBeDefined());
    errorHandler()!({ type: 'error', message: raw });
    expect(mockToast.error).toHaveBeenCalledWith('common.genericError');
  });

  it('unsubscribes the same handler on unmount', async () => {
    const { unmount } = renderView();
    await waitFor(() => expect(errorHandler()).toBeDefined());
    const h = errorHandler();
    unmount();
    expect(mockOff).toHaveBeenCalledWith('error', h);
  });
});

describe('ConversationView — file upload errors', () => {
  beforeEach(() => { mockGetMessages.mockResolvedValue([]); });

  it('shows the blocked message on 403 errors.chat.blocked', async () => {
    mockUpload.mockRejectedValue({ response: { status: 403, data: { message: 'errors.chat.blocked' } } });
    renderView();
    fireEvent.click(await screen.findByText('send-file'));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('errors.chat.blocked'));
  });

  it('shows the generic error on a non-key server message (status 500)', async () => {
    mockUpload.mockRejectedValue({ response: { status: 500, data: { message: 'Internal boom' } } });
    renderView();
    fireEvent.click(await screen.findByText('send-file'));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith('common.genericError'));
  });
});

// T7 follow-up: "load more" pages with the `before` cursor. The cursor must be the
// OLDEST message held (allMessages is ascending), or scrollback repeats or skips rows.
describe('ConversationView — load more', () => {
  it('asks for the messages older than the oldest one loaded, page after page', async () => {
    mockGetMessages.mockImplementation(async (_conv: string, _page: number, _limit?: number, before?: string) => {
      if (!before) return range(100, 150);      // page 1: the newest 50, ascending
      if (before === 'dm-100') return range(50, 100);
      return range(0, 10);
    });

    renderView();
    await screen.findByText('message 149');

    fireEvent.click(screen.getByText('chat.loadMore'));
    await screen.findByText('message 50');
    expect(mockGetMessages).toHaveBeenLastCalledWith('conv-1', 1, 50, 'dm-100');

    fireEvent.click(screen.getByText('chat.loadMore'));
    await screen.findByText('message 0');
    expect(mockGetMessages).toHaveBeenLastCalledWith('conv-1', 1, 50, 'dm-50');

    // Fewer than 50 came back: there is nothing older, the button goes away.
    await waitFor(() => expect(screen.queryByText('chat.loadMore')).not.toBeInTheDocument());
  });
});
