import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../plugins/prisma', () => {
  const m = () => ({ findMany: vi.fn().mockResolvedValue([]) });
  const friendship = {
    ...m(), findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn(), update: vi.fn(),
    updateMany: vi.fn(), deleteMany: vi.fn(), create: vi.fn(),
  };
  const tx = {
    friendship: {
      findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn(),
    },
    conversation: { deleteMany: vi.fn() },
    friendRequest: { deleteMany: vi.fn() },
  };
  return {
    default: {
      friendship, friendRequest: { findUnique: vi.fn(), update: vi.fn() }, user: { findUnique: vi.fn() },
      sharedNote: m(), sharedNotebook: m(), sharedTaskList: m(), sharedKanbanBoard: m(), groupMember: m(),
      $transaction: vi.fn(async (cb: any) => cb(tx)),
      __tx: tx,
    },
  };
});

vi.mock('../notification.service', () => ({ createNotification: vi.fn() }));
vi.mock('../../utils/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import prisma from '../../plugins/prisma';
import logger from '../../utils/logger';
import { getAutoFriendCandidates, blockFriend, unblockFriend, isBlockedWithAny, isBlocked, acceptFriendRequest } from '../friendship.service';

const prismaMock = prisma as any;

describe('getAutoFriendCandidates', () => {
  beforeEach(() => vi.clearAllMocks());

  it('derives suggestions only from non-vault note shares', async () => {
    await getAutoFriendCandidates('u1');

    const where = prismaMock.sharedNote.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('ACCEPTED');
    expect(where.note).toEqual({ isVault: false });
    expect(where.OR).toEqual([{ userId: 'u1' }, { note: { userId: 'u1' } }]);
  });
});

describe('blockFriend / unblockFriend', () => {
  const tx = prismaMock.__tx;
  // 'a' < 'b': a is userAId
  beforeEach(() => {
    vi.resetAllMocks();
    prismaMock.$transaction.mockImplementation(async (cb: any) => cb(tx));
    tx.friendship.updateMany.mockResolvedValue({ count: 0 });
  });
  const p2002 = () => Object.assign(new Error('unique'), { code: 'P2002' });

  it('block from no row creates BLOCKED_BY_<caller> and deletes the DIRECT conversations', async () => {
    tx.friendship.findUnique.mockResolvedValue(null);
    await blockFriend('b', 'a');
    expect(tx.friendship.create).toHaveBeenCalledWith({ data: { userAId: 'a', userBId: 'b', status: 'BLOCKED_BY_B' } });
    expect(tx.conversation.deleteMany).toHaveBeenCalledOnce();
  });

  it.each([['a', 'b', 'BLOCKED_BY_A'], ['b', 'a', 'BLOCKED_BY_B']])(
    'block on an ACTIVE row flips the status and deletes the DIRECT conversations (caller %s)', async (caller, other, status) => {
      tx.friendship.updateMany.mockResolvedValue({ count: 1 });
      await blockFriend(caller, other);
      expect(tx.friendship.updateMany).toHaveBeenCalledWith({
        where: { userAId: 'a', userBId: 'b', status: 'ACTIVE' }, data: { status },
      });
      expect(tx.friendship.create).not.toHaveBeenCalled();
      expect(tx.conversation.deleteMany).toHaveBeenCalledOnce();
    });

  it('repeat block by the same blocker writes nothing and deletes nothing', async () => {
    tx.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await blockFriend('a', 'b');
    expect(tx.friendship.create).not.toHaveBeenCalled();
    expect(tx.conversation.deleteMany).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('block-back throws ForbiddenError friendship.errors.blocked, writes nothing, deletes nothing', async () => {
    tx.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await expect(blockFriend('b', 'a')).rejects.toThrow('friendship.errors.blocked');
    expect(tx.friendship.create).not.toHaveBeenCalled();
    expect(tx.conversation.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes every DIRECT conversation of the pair in one deleteMany, groups excluded', async () => {
    tx.friendship.updateMany.mockResolvedValue({ count: 1 });
    await blockFriend('a', 'b');
    expect(tx.conversation.deleteMany).toHaveBeenCalledWith({
      where: {
        type: 'DIRECT',
        AND: [{ participants: { some: { userId: 'a' } } }, { participants: { some: { userId: 'b' } } }],
      },
    });
  });

  it('blockFriend on oneself -> BadRequestError cannotAddSelf; no transaction, no write, no delete', async () => {
    await expect(blockFriend('a', 'a')).rejects.toThrow('friendship.errors.cannotAddSelf');
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(tx.friendship.updateMany).not.toHaveBeenCalled();
    expect(tx.friendship.create).not.toHaveBeenCalled();
    expect(tx.conversation.deleteMany).not.toHaveBeenCalled();
  });

  const pairRequests = {
    where: { OR: [{ fromId: 'b', toId: 'a' }, { fromId: 'a', toId: 'b' }] },
  };

  it("block from no row deletes the pair's friend requests in both directions (any status)", async () => {
    tx.friendship.findUnique.mockResolvedValue(null);
    await blockFriend('b', 'a');
    expect(tx.friendRequest.deleteMany).toHaveBeenCalledOnce();
    expect(tx.friendRequest.deleteMany).toHaveBeenCalledWith(pairRequests);
  });

  it('block on an ACTIVE row deletes the pair requests too', async () => {
    tx.friendship.updateMany.mockResolvedValue({ count: 1 });
    await blockFriend('b', 'a');
    expect(tx.friendRequest.deleteMany).toHaveBeenCalledOnce();
    expect(tx.friendRequest.deleteMany).toHaveBeenCalledWith(pairRequests);
  });

  it('repeat block by the same blocker deletes no request', async () => {
    tx.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await blockFriend('a', 'b');
    expect(tx.friendRequest.deleteMany).not.toHaveBeenCalled();
  });

  it('block-back (refused) deletes no request', async () => {
    tx.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await expect(blockFriend('b', 'a')).rejects.toThrow('friendship.errors.blocked');
    expect(tx.friendRequest.deleteMany).not.toHaveBeenCalled();
  });

  it('P2002 on create re-runs the transaction once and then decides', async () => {
    tx.friendship.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'BLOCKED_BY_A' });
    tx.friendship.create.mockRejectedValueOnce(p2002());
    await expect(blockFriend('b', 'a')).rejects.toThrow('friendship.errors.blocked');
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(2);
  });

  it('a second P2002 is rethrown', async () => {
    tx.friendship.findUnique.mockResolvedValue(null);
    tx.friendship.create.mockRejectedValue(p2002());
    await expect(blockFriend('b', 'a')).rejects.toMatchObject({ code: 'P2002' });
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(2);
  });

  it("logs 'User blocked' only when the status was written", async () => {
    tx.friendship.updateMany.mockResolvedValue({ count: 1 });
    await blockFriend('a', 'b');
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('unblock by the blocker deletes the row', async () => {
    prismaMock.friendship.deleteMany.mockResolvedValue({ count: 1 });
    await unblockFriend('b', 'a');
    expect(prismaMock.friendship.deleteMany).toHaveBeenCalledWith({
      where: { userAId: 'a', userBId: 'b', status: 'BLOCKED_BY_B' },
    });
    expect(prismaMock.friendship.update).not.toHaveBeenCalled();
  });

  it('unblock by the other party -> notBlocker, row unchanged', async () => {
    prismaMock.friendship.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await expect(unblockFriend('b', 'a')).rejects.toThrow('friendship.errors.notBlocker');
  });

  it('unblock with no row -> notFound', async () => {
    prismaMock.friendship.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.friendship.findUnique.mockResolvedValue(null);
    await expect(unblockFriend('b', 'a')).rejects.toThrow('friendship.errors.notFound');
  });

  it('stranger blocks then unblocks: no row remains, isBlocked false', async () => {
    let row: { status: string } | null = null;
    tx.friendship.findUnique.mockImplementation(async () => row);
    tx.friendship.create.mockImplementation(async ({ data }: any) => { row = { status: data.status }; });
    prismaMock.friendship.deleteMany.mockImplementation(async ({ where }: any) => {
      if (row?.status === where.status) { row = null; return { count: 1 }; }
      return { count: 0 };
    });
    prismaMock.friendship.findUnique.mockImplementation(async () => row);
    await blockFriend('a', 'b');
    await unblockFriend('a', 'b');
    expect(row).toBeNull();
    await expect(isBlocked('a', 'b')).resolves.toBe(false);
  });
});

describe('acceptFriendRequest', () => {
  beforeEach(() => vi.resetAllMocks());

  it('while blocked -> blocked error and the request is NOT updated', async () => {
    prismaMock.friendRequest.findUnique.mockResolvedValue({ id: 'r', toId: 'b', fromId: 'a', status: 'PENDING' });
    prismaMock.friendship.findUnique.mockResolvedValue({ status: 'BLOCKED_BY_A' });
    await expect(acceptFriendRequest('r', 'b')).rejects.toThrow('friendship.errors.blocked');
    expect(prismaMock.friendRequest.update).not.toHaveBeenCalled();
  });
});

describe('isBlockedWithAny', () => {
  it('empty list -> false, no query', async () => {
    prismaMock.friendship.findFirst.mockClear();
    await expect(isBlockedWithAny('a', [])).resolves.toBe(false);
    expect(prismaMock.friendship.findFirst).not.toHaveBeenCalled();
  });

  it('one query, both column orders, true when a row is found', async () => {
    prismaMock.friendship.findFirst.mockResolvedValue({ userAId: 'a' });
    await expect(isBlockedWithAny('a', ['b', 'c'])).resolves.toBe(true);
    expect(prismaMock.friendship.findFirst.mock.calls[0][0].where.OR).toEqual([
      { userAId: 'a', userBId: { in: ['b', 'c'] } },
      { userBId: 'a', userAId: { in: ['b', 'c'] } },
    ]);
  });

  it('no row -> false', async () => {
    prismaMock.friendship.findFirst.mockResolvedValue(null);
    await expect(isBlockedWithAny('a', ['b'])).resolves.toBe(false);
  });
});
