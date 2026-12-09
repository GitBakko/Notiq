import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../plugins/prisma', () => ({
  default: {
    conversation: { findFirst: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    conversationParticipant: { findUnique: vi.fn() },
    directMessage: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    messageReaction: { upsert: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
  },
}));
vi.mock('../friendship.service', () => ({ isBlocked: vi.fn(), isBlockedWithAny: vi.fn() }));
vi.mock('../../utils/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import prisma from '../../plugins/prisma';
import { isBlocked, isBlockedWithAny } from '../friendship.service';
import {
  getOrCreateDirectConversation,
  sendMessage,
  createGroupConversation,
  editMessage,
  setReaction,
  removeReaction,
} from '../chat-direct.service';

const p = prisma as any;
const mockIsBlocked = isBlocked as any;
const mockBlockedAny = isBlockedWithAny as any;

beforeEach(() => {
  vi.resetAllMocks();
  mockIsBlocked.mockResolvedValue(false);
  mockBlockedAny.mockResolvedValue(false);
});

describe('getOrCreateDirectConversation', () => {
  it('rejects a blocked pair even when a conversation exists', async () => {
    mockIsBlocked.mockResolvedValue(true);
    p.conversation.findFirst.mockResolvedValue({ id: 'c1' });
    await expect(getOrCreateDirectConversation('a', 'b')).rejects.toThrow('errors.chat.blocked');
    expect(p.conversation.create).not.toHaveBeenCalled();
  });

  it('rejects a blocked pair when none exists, creating nothing', async () => {
    mockIsBlocked.mockResolvedValue(true);
    p.conversation.findFirst.mockResolvedValue(null);
    await expect(getOrCreateDirectConversation('a', 'b')).rejects.toThrow('errors.chat.blocked');
    expect(p.conversation.create).not.toHaveBeenCalled();
  });

  it('returns the existing conversation when not blocked', async () => {
    p.conversation.findFirst.mockResolvedValue({ id: 'c1' });
    await expect(getOrCreateDirectConversation('a', 'b')).resolves.toEqual({ id: 'c1' });
    expect(p.conversation.create).not.toHaveBeenCalled();
  });

  it('creates one when not blocked and none exists', async () => {
    p.conversation.findFirst.mockResolvedValue(null);
    p.conversation.create.mockResolvedValue({ id: 'c2' });
    await expect(getOrCreateDirectConversation('a', 'b')).resolves.toEqual({ id: 'c2' });
    expect(p.conversation.create).toHaveBeenCalledOnce();
  });
});

describe('sendMessage', () => {
  const conv = (type: string) => ({
    type,
    participants: [{ userId: 'a' }, { userId: 'b' }, { userId: 'c' }],
  });

  beforeEach(() => {
    p.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1' });
    p.directMessage.create.mockResolvedValue({ id: 'm1' });
    p.conversation.update.mockResolvedValue({});
  });

  it('rejects in a DIRECT conversation with a block, creating no message', async () => {
    p.conversation.findUnique.mockResolvedValue({ type: 'DIRECT', participants: [{ userId: 'a' }, { userId: 'b' }] });
    mockIsBlocked.mockResolvedValue(true);
    await expect(sendMessage('c1', 'a', { content: 'hi' })).rejects.toThrow('errors.chat.blocked');
    expect(mockIsBlocked).toHaveBeenCalledWith('a', 'b');
    expect(p.directMessage.create).not.toHaveBeenCalled();
  });

  it('sends in a GROUP even if two members are blocked', async () => {
    p.conversation.findUnique.mockResolvedValue(conv('GROUP'));
    mockIsBlocked.mockResolvedValue(true);
    await expect(sendMessage('c1', 'a', { content: 'hi' })).resolves.toEqual({ id: 'm1' });
    expect(p.directMessage.create).toHaveBeenCalledOnce();
  });

  it('rejects a non-participant', async () => {
    p.conversationParticipant.findUnique.mockResolvedValue(null);
    await expect(sendMessage('c1', 'x', { content: 'hi' })).rejects.toThrow('errors.chat.notParticipant');
    expect(p.directMessage.create).not.toHaveBeenCalled();
  });
});

describe('createGroupConversation', () => {
  it('rejects when creator is blocked with a participant, creating nothing; one query only', async () => {
    mockBlockedAny.mockResolvedValue(true);
    await expect(createGroupConversation('a', 'g', ['b', 'c'])).rejects.toThrow('errors.chat.blocked');
    expect(mockBlockedAny).toHaveBeenCalledOnce();
    expect(mockBlockedAny).toHaveBeenCalledWith('a', ['b', 'c']);
    expect(mockIsBlocked).not.toHaveBeenCalled();
    expect(p.conversation.create).not.toHaveBeenCalled();
  });

  it('creates the group with no block', async () => {
    p.conversation.create.mockResolvedValue({ id: 'g1' });
    await expect(createGroupConversation('a', 'g', ['b', 'c'])).resolves.toEqual({ id: 'g1' });
    expect(mockBlockedAny).toHaveBeenCalledOnce();
    expect(mockIsBlocked).not.toHaveBeenCalled();
    expect(p.conversation.create).toHaveBeenCalledOnce();
  });
});

describe('editMessage / setReaction block enforcement', () => {
  const direct = { type: 'DIRECT', participants: [{ userId: 'a' }, { userId: 'b' }] };
  const group = { type: 'GROUP', participants: [{ userId: 'a' }, { userId: 'b' }, { userId: 'c' }] };

  beforeEach(() => {
    p.directMessage.findUnique.mockResolvedValue({
      id: 'm1', conversationId: 'c1', senderId: 'a', isDeleted: false, createdAt: new Date(),
    });
    p.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1' });
    p.directMessage.update.mockResolvedValue({ id: 'm1' });
    p.messageReaction.upsert.mockResolvedValue({});
    p.messageReaction.findMany.mockResolvedValue([]);
  });

  it('editMessage in a blocked DIRECT conversation -> blocked, no update', async () => {
    p.conversation.findUnique.mockResolvedValue(direct);
    mockIsBlocked.mockResolvedValue(true);
    await expect(editMessage('m1', 'a', 'x')).rejects.toThrow('errors.chat.blocked');
    expect(p.directMessage.update).not.toHaveBeenCalled();
  });

  it('setReaction in a blocked DIRECT conversation -> blocked, no upsert', async () => {
    p.conversation.findUnique.mockResolvedValue(direct);
    mockIsBlocked.mockResolvedValue(true);
    await expect(setReaction('m1', 'a', '👍')).rejects.toThrow('errors.chat.blocked');
    expect(p.messageReaction.upsert).not.toHaveBeenCalled();
  });

  it('edit and reaction in a GROUP with a block between two members -> allowed', async () => {
    p.conversation.findUnique.mockResolvedValue(group);
    mockIsBlocked.mockResolvedValue(true);
    await expect(editMessage('m1', 'a', 'x')).resolves.toEqual({ id: 'm1' });
    await expect(setReaction('m1', 'a', '👍')).resolves.toEqual([]);
  });
});

describe('message length cap', () => {
  beforeEach(() => {
    p.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1' });
    p.conversation.findUnique.mockResolvedValue({ type: 'GROUP', participants: [{ userId: 'a' }] });
    p.directMessage.create.mockResolvedValue({ id: 'm1' });
    p.conversation.update.mockResolvedValue({});
    p.directMessage.findUnique.mockResolvedValue({
      id: 'm1', conversationId: 'c1', senderId: 'a', isDeleted: false, createdAt: new Date(),
    });
    p.directMessage.update.mockResolvedValue({ id: 'm1' });
  });

  it('sendMessage rejects 5001 chars with errors.chat.messageTooLong, nothing written', async () => {
    await expect(sendMessage('c1', 'a', { content: 'x'.repeat(5001) })).rejects.toThrow('errors.chat.messageTooLong');
    expect(p.directMessage.create).not.toHaveBeenCalled();
  });

  it('sendMessage accepts 5000', async () => {
    await expect(sendMessage('c1', 'a', { content: 'x'.repeat(5000) })).resolves.toEqual({ id: 'm1' });
  });

  it('editMessage rejects 5001 chars', async () => {
    await expect(editMessage('m1', 'a', 'x'.repeat(5001))).rejects.toThrow('errors.chat.messageTooLong');
    expect(p.directMessage.update).not.toHaveBeenCalled();
  });
});

describe('removeReaction', () => {
  it('refuses a non-participant (errors.chat.notParticipant), nothing deleted', async () => {
    p.directMessage.findUnique.mockResolvedValue({ conversationId: 'c1' });
    p.conversationParticipant.findUnique.mockResolvedValue(null);
    await expect(removeReaction('m1', 'x')).rejects.toThrow('errors.chat.notParticipant');
    expect(p.messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  it('on a missing message -> errors.chat.messageNotFound', async () => {
    p.directMessage.findUnique.mockResolvedValue(null);
    await expect(removeReaction('m1', 'a')).rejects.toThrow('errors.chat.messageNotFound');
    expect(p.messageReaction.deleteMany).not.toHaveBeenCalled();
  });

  it('a participant removes their reaction', async () => {
    p.directMessage.findUnique.mockResolvedValue({ conversationId: 'c1' });
    p.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1' });
    p.messageReaction.deleteMany.mockResolvedValue({ count: 1 });
    p.messageReaction.findMany.mockResolvedValue([]);
    await expect(removeReaction('m1', 'a')).resolves.toEqual([]);
    expect(p.messageReaction.deleteMany).toHaveBeenCalledWith({ where: { messageId: 'm1', userId: 'a' } });
  });
});
