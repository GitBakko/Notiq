import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { mockService } = vi.hoisted(() => ({
  mockService: {
    getFriends: vi.fn(),
    getFriendSuggestions: vi.fn(),
    searchUsers: vi.fn(),
    getPendingRequests: vi.fn(),
    sendFriendRequest: vi.fn(),
    getOrCreateDirectConversation: vi.fn(),
  },
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../chatService', () => mockService);

import toast from 'react-hot-toast';
import FriendRequestModal from '../FriendRequestModal';

beforeEach(() => {
  vi.clearAllMocks();
  mockService.getFriends.mockResolvedValue([]);
  mockService.getFriendSuggestions.mockResolvedValue([
    { id: 'u-9', name: 'Zoe', email: 'zoe@example.com', avatarUrl: null, color: null },
  ]);
  mockService.getPendingRequests.mockResolvedValue([]);
  mockService.sendFriendRequest.mockResolvedValue(undefined);
});

describe('FriendRequestModal — start chat rejected', () => {
  it('shows the server message and resets loading on 403 errors.chat.blocked', async () => {
    mockService.getFriends.mockResolvedValue([
      { id: 'u-5', name: 'Fay', email: 'fay@example.com', avatarUrl: null, color: null },
    ]);
    mockService.getOrCreateDirectConversation.mockRejectedValue(
      { response: { status: 403, data: { message: 'errors.chat.blocked' } } });
    const onStartChat = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FriendRequestModal isOpen onClose={() => {}} onStartChat={onStartChat} />
      </QueryClientProvider>,
    );

    const startBtn = (await screen.findByText('chat.startChat')).closest('button')!;
    fireEvent.click(startBtn);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('errors.chat.blocked'));
    expect(onStartChat).not.toHaveBeenCalled();
    expect(mockService.getOrCreateDirectConversation).toHaveBeenCalledWith('u-5');
    await waitFor(() => expect(startBtn).not.toBeDisabled());
  });
  it('shows the generic error, never the raw text, on a non-key server message', async () => {
    mockService.getFriends.mockResolvedValue([
      { id: 'u-5', name: 'Fay', email: 'fay@example.com', avatarUrl: null, color: null },
    ]);
    mockService.getOrCreateDirectConversation.mockRejectedValue(
      { response: { status: 400, data: { message: 'Body cannot be empty when content-type is set to application/json' } } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FriendRequestModal isOpen onClose={() => {}} onStartChat={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click((await screen.findByText('chat.startChat')).closest('button')!);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('common.genericError'));
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining('Body cannot'));
  });
});

// Follow-up of #9: friend REQUESTS lived under two caches too — ['chat', ...] in this
// modal and ['friends', ...] in SharedWithMePage — and sending a request here
// invalidated ['chat','sentRequests'], a key no query ever used.
describe('FriendRequestModal — friend request caches', () => {
  it('shares the pending-requests cache with the sharing page', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FriendRequestModal isOpen onClose={() => {}} onStartChat={() => {}} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockService.getPendingRequests).toHaveBeenCalled());
    expect(client.getQueryCache().find({ queryKey: ['friends', 'pendingRequests'], exact: true })).toBeDefined();
    expect(client.getQueryCache().find({ queryKey: ['chat', 'pendingRequests'], exact: true })).toBeUndefined();
  });

  it('refreshes the sent-requests list the sharing page reads after sending a request', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(
      <QueryClientProvider client={client}>
        <FriendRequestModal isOpen onClose={() => {}} onStartChat={() => {}} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByText('friends.findFriends'));
    fireEvent.click(await screen.findByText('friends.addFriend'));

    await waitFor(() => expect(mockService.sendFriendRequest).toHaveBeenCalledWith('u-9'));
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['friends', 'sentRequests'] }));
  });
});
