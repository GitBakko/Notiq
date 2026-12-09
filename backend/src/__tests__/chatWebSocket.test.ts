import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('jsonwebtoken', () => ({ default: { verify: vi.fn() } }));
vi.mock('../plugins/prisma', () => ({
  default: {
    user: { findUnique: vi.fn() },
    conversationParticipant: { findMany: vi.fn() },
    friendship: { findMany: vi.fn() },
    directMessage: { findUnique: vi.fn() },
  },
}));
vi.mock('../utils/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../services/chat-direct.service', () => ({
  sendMessage: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  setReaction: vi.fn(),
  removeReaction: vi.fn(),
  updateReadReceipt: vi.fn(),
}));
vi.mock('../services/notification.service', () => ({ createNotification: vi.fn() }));

import jwt from 'jsonwebtoken';
import prisma from '../plugins/prisma';
import { sendMessage, setReaction } from '../services/chat-direct.service';
import logger from '../utils/logger';
import { AppError } from '../utils/errors';
import http from 'http';
import net from 'net';
import { authenticateFromUrl, chatWss, disconnectUserChat, isUserOnline } from '../chatWebSocket';
import { editMessage, deleteMessage, removeReaction, updateReadReceipt } from '../services/chat-direct.service';

const C1 = '11111111-1111-4111-8111-111111111111';
const M1 = '22222222-2222-4222-8222-222222222222';
const p = prisma as any;
const verify = (jwt as any).verify as ReturnType<typeof vi.fn>;
let uid = 0;
const nextUser = (p: string) => `${p}${++uid}`;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.resetAllMocks();
  p.friendship.findMany.mockResolvedValue([]);
});

describe('authenticateFromUrl', () => {
  it('no token -> null, no DB call', async () => {
    await expect(authenticateFromUrl('/chat-ws')).resolves.toBeNull();
    expect(p.user.findUnique).not.toHaveBeenCalled();
  });

  it('invalid token -> null, no DB call', async () => {
    verify.mockImplementation(() => { throw new Error('bad'); });
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBeNull();
    expect(p.user.findUnique).not.toHaveBeenCalled();
  });

  it('matching tokenVersion -> id claim', async () => {
    verify.mockReturnValue({ id: 'u1', tokenVersion: 2 });
    p.user.findUnique.mockResolvedValue({ tokenVersion: 2 });
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBe('u1');
  });

  it('legacy userId claim -> same checks', async () => {
    verify.mockReturnValue({ userId: 'u2', tokenVersion: 1 });
    p.user.findUnique.mockResolvedValue({ tokenVersion: 1 });
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBe('u2');
    expect(p.user.findUnique).toHaveBeenCalledWith({ where: { id: 'u2' }, select: { tokenVersion: true } });
  });

  it('tokenVersion mismatch -> null', async () => {
    verify.mockReturnValue({ id: 'u1', tokenVersion: 1 });
    p.user.findUnique.mockResolvedValue({ tokenVersion: 2 });
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBeNull();
  });

  it('user not found -> null', async () => {
    verify.mockReturnValue({ id: 'u1', tokenVersion: 1 });
    p.user.findUnique.mockResolvedValue(null);
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBeNull();
  });

  it('token without tokenVersion, user exists -> userId', async () => {
    verify.mockReturnValue({ id: 'u1' });
    p.user.findUnique.mockResolvedValue({ tokenVersion: 5 });
    await expect(authenticateFromUrl('/chat-ws?token=x')).resolves.toBe('u1');
  });

  it('DB error rejects', async () => {
    verify.mockReturnValue({ id: 'u1', tokenVersion: 1 });
    p.user.findUnique.mockRejectedValue(new Error('db down'));
    await expect(authenticateFromUrl('/chat-ws?token=x')).rejects.toThrow('db down');
  });
});

function connect(userId: string) {
  const handlers: Record<string, (...a: any[]) => void> = {};
  const ws: any = {
    __userId: userId,
    readyState: 1, // ws OPEN
    send: vi.fn(),
    close: vi.fn(),
    ping: vi.fn(),
    on: (ev: string, h: (...a: any[]) => void) => { handlers[ev] = h; },
    terminate: vi.fn(),
  };
  chatWss.emit('connection', ws);
  return { ws, handlers, raw: (frame: string) => handlers.message(frame), message: (obj: object) => handlers.message(JSON.stringify(obj)) };
}

describe('typing events', () => {
  it('delivers to other participants, not the sender, with one participants query', async () => {
    const sender = connect('s1');
    const other = connect('o1');
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: 's1' }, { userId: 'o1' }]);
    sender.message({ type: 'typing:start', conversationId: C1 });
    await flush();
    expect(other.ws.send).toHaveBeenCalledWith(expect.stringContaining('typing:indicator'));
    expect(sender.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('typing:indicator'));
    expect(p.conversationParticipant.findMany).toHaveBeenCalledTimes(1);
  });

  it('drops typing from a non-participant', async () => {
    const intruder = connect('x1');
    const other = connect('o2');
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: 'o2' }, { userId: 'o3' }]);
    intruder.message({ type: 'typing:start', conversationId: C1 });
    await flush();
    expect(other.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('typing:indicator'));
  });
});

describe('handler errors', () => {
  it('hides a non-AppError message', async () => {
    const c = connect('e1');
    (sendMessage as any).mockRejectedValue(new Error('Invalid prisma.foo() invocation'));
    c.message({ type: 'message:send', conversationId: C1, content: 'x' });
    await flush();
    expect(c.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'error', message: 'errors.common.internalError' }));
  });

  it('passes an AppError key through', async () => {
    const c = connect('e2');
    (sendMessage as any).mockRejectedValue(new AppError(403, 'errors.chat.blocked'));
    c.message({ type: 'message:send', conversationId: C1, content: 'x' });
    await flush();
    expect(c.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'error', message: 'errors.chat.blocked' }));
  });
});

describe('hostile frames', () => {
  let unhandled: ReturnType<typeof vi.fn>;
  beforeEach(() => { unhandled = vi.fn(); process.on('unhandledRejection', unhandled); });
  afterEach(() => { process.off('unhandledRejection', unhandled); });

  it.each(['null', '42', '"x"', '[]', '{}'])('frame %s: no throw, no unhandled rejection, no service call', async (frame) => {
    const c = connect('h1');
    expect(() => c.raw(frame)).not.toThrow();
    await flush();
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(setReaction).not.toHaveBeenCalled();
    expect(p.conversationParticipant.findMany).not.toHaveBeenCalled();
  });

  it('a throwing ws.send inside the error path does not escape', async () => {
    const c = connect('h2');
    (sendMessage as any).mockRejectedValue(new Error('boom'));
    c.ws.send.mockImplementation(() => { throw new Error('socket gone'); });
    c.message({ type: 'message:send', conversationId: C1, content: 'x' });
    await flush();
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect((logger.error as any).mock.calls.some((a: any[]) => a[1] === 'Chat WS message handler error')).toBe(true);
  });
});

describe('presence failures', () => {
  let unhandled: ReturnType<typeof vi.fn>;
  beforeEach(() => { unhandled = vi.fn(); process.on('unhandledRejection', unhandled); });
  afterEach(() => { process.off('unhandledRejection', unhandled); });

  it('Prisma rejects during connect: no unhandled rejection, socket stays usable', async () => {
    p.friendship.findMany.mockRejectedValue(new Error('db down'));
    const c = connect('pr1');
    await flush();
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
    expect(c.ws.close).not.toHaveBeenCalled();
    (sendMessage as any).mockResolvedValue({ id: 'm1' });
    c.message({ type: 'message:send', conversationId: C1, content: 'x', tempId: 't' });
    await flush();
    expect(c.ws.send).toHaveBeenCalledWith(expect.stringContaining('message:ack'));
  });

  it('Prisma rejects during close: no unhandled rejection', async () => {
    const c = connect('pr2');
    await flush();
    p.friendship.findMany.mockRejectedValue(new Error('db down'));
    c.handlers.close();
    await flush();
    await flush();
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('typing without a usable conversation id', () => {
  it.each([[undefined], [{ not: 'x' }], ['']])('conversationId %j: no query, nothing sent', async (conversationId) => {
    const sender = connect('t1');
    const other = connect('t2');
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: 't1' }, { userId: 't2' }]);
    sender.message({ type: 'typing:start', conversationId });
    await flush();
    expect(p.conversationParticipant.findMany).not.toHaveBeenCalled();
    expect(other.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('typing:indicator'));
  });
});

describe('reaction:set emoji validation', () => {
  it.each([[undefined], [42], [''], ['x'.repeat(33)]])('emoji %j: setReaction not called, nothing broadcast', async (emoji) => {
    const c = connect('r1');
    const other = connect('r2');
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: 'r1' }, { userId: 'r2' }]);
    c.message({ type: 'reaction:set', messageId: M1, emoji });
    await flush();
    expect(setReaction).not.toHaveBeenCalled();
    expect(other.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('reaction:updated'));
  });

  it.each([['👍'], ['👨‍👩‍👧‍👦']])('emoji %s: setReaction called', async (emoji) => {
    const c = connect('r3');
    (setReaction as any).mockResolvedValue([]);
    p.directMessage.findUnique.mockResolvedValue({ conversationId: C1 });
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: 'r3' }]);
    c.message({ type: 'reaction:set', messageId: M1, emoji });
    await flush();
    expect(setReaction).toHaveBeenCalledWith(M1, 'r3', emoji);
  });
});

describe('socket error listener', () => {
  it('registers an error listener before the 4001 return', () => {
    const handlers: Record<string, (...a: any[]) => void> = {};
    const ws: any = { readyState: 1, send: vi.fn(), close: vi.fn(), ping: vi.fn(), on: (e: string, h: any) => { handlers[e] = h; } };
    chatWss.emit('connection', ws);
    expect(ws.close).toHaveBeenCalledWith(4001, 'Not authenticated');
    expect(handlers.error).toBeTypeOf('function');
  });

  it('registers an error listener on a socket refused with 4002', () => {
    for (let i = 0; i < 5; i++) connect('many1');
    const handlers: Record<string, (...a: any[]) => void> = {};
    const ws: any = { __userId: 'many1', readyState: 1, send: vi.fn(), close: vi.fn(), ping: vi.fn(), on: (e: string, h: any) => { handlers[e] = h; } };
    chatWss.emit('connection', ws);
    expect(ws.close).toHaveBeenCalledWith(4002, 'Too many connections');
    expect(handlers.error).toBeTypeOf('function');
  });

  it('a socket error is logged, not thrown', () => {
    const c = connect('err1');
    expect(() => c.handlers.error(new Error('Invalid WebSocket frame: MASK must be set'))).not.toThrow();
    expect((logger.warn as any).mock.calls.some((a: any[]) => a[1] === 'Chat WS socket error')).toBe(true);
  });
});

describe('frame schema: accepted frames', () => {
  const ok = { id: M1, conversationId: C1, content: 'x', editedAt: null };
  it.each<[string, object, () => unknown]>([
    ['read:update', { type: 'read:update', conversationId: C1 }, () => expect(updateReadReceipt).toHaveBeenCalledWith(C1, expect.stringContaining('a1'))],
    ['conversation:focus', { type: 'conversation:focus', conversationId: C1 }, () => undefined],
    ['conversation:blur', { type: 'conversation:blur', conversationId: C1 }, () => undefined],
    ['typing:start', { type: 'typing:start', conversationId: C1 }, () => expect(p.conversationParticipant.findMany).toHaveBeenCalled()],
    ['message:send', { type: 'message:send', conversationId: C1, content: 'hi', tempId: 't1' }, () => expect(sendMessage).toHaveBeenCalledWith(C1, expect.stringContaining('a1'), { content: 'hi', replyToId: undefined })],
    ['message:send reply', { type: 'message:send', conversationId: C1, content: 'hi', tempId: 't1', replyToId: M1 }, () => expect(sendMessage).toHaveBeenCalledWith(C1, expect.stringContaining('a1'), { content: 'hi', replyToId: M1 })],
    ['reaction:set', { type: 'reaction:set', messageId: M1, emoji: '👍' }, () => expect(setReaction).toHaveBeenCalledWith(M1, expect.stringContaining('a1'), '👍')],
    ['reaction:set zwj', { type: 'reaction:set', messageId: M1, emoji: '👨‍👩‍👧‍👦' }, () => expect(setReaction).toHaveBeenCalledWith(M1, expect.stringContaining('a1'), '👨‍👩‍👧‍👦')],
    ['message:edit', { type: 'message:edit', messageId: M1, content: 'y' }, () => expect(editMessage).toHaveBeenCalledWith(M1, expect.stringContaining('a1'), 'y')],
    ['message:delete', { type: 'message:delete', conversationId: C1, messageId: M1 }, () => expect(deleteMessage).toHaveBeenCalledWith(M1, expect.stringContaining('a1'))],
  ])('%s', async (_n, frame, check) => {
    const c = connect(nextUser('a1-'));
    (sendMessage as any).mockResolvedValue(ok);
    (editMessage as any).mockResolvedValue(ok);
    (deleteMessage as any).mockResolvedValue(M1);
    (setReaction as any).mockResolvedValue([]);
    p.directMessage.findUnique.mockResolvedValue({ conversationId: C1 });
    p.conversationParticipant.findMany.mockResolvedValue([{ userId: c.ws.__userId }]);
    c.message(frame);
    await flush();
    await flush();
    check();
    expect((logger.warn as any).mock.calls.some((a: any[]) => a[1] === 'Chat WS frame rejected')).toBe(false);
    expect(c.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"error"'));
  });
});

describe('frame schema: hostile frames', () => {
  const hostile: [string, string][] = [
    ['null', 'null'], ['42', '42'], ['"x"', '"x"'], ['[]', '[]'], ['{}', '{}'],
    ['reaction:remove no messageId', JSON.stringify({ type: 'reaction:remove' })],
    ['message:edit messageId 42', JSON.stringify({ type: 'message:edit', messageId: 42, content: 'x' })],
    ['reaction:set emoji empty', JSON.stringify({ type: 'reaction:set', messageId: M1, emoji: '' })],
    ['reaction:set emoji 33', JSON.stringify({ type: 'reaction:set', messageId: M1, emoji: 'x'.repeat(33) })],
    ['reaction:set emoji number', JSON.stringify({ type: 'reaction:set', messageId: M1, emoji: 5 })],
    ['message:send replyToId x', JSON.stringify({ type: 'message:send', conversationId: C1, content: 'x', replyToId: 'x' })],
    ['message:send tempId 65', JSON.stringify({ type: 'message:send', conversationId: C1, content: 'x', tempId: 't'.repeat(65) })],
    ['typing:start no conversationId', JSON.stringify({ type: 'typing:start' })],
    ['typing:start object conversationId', JSON.stringify({ type: 'typing:start', conversationId: { not: 'x' } })],
    ['unknown type 10000', JSON.stringify({ type: 'x'.repeat(10000) })],
    ['invalid JSON', '{"type":'],
  ];
  it.each(hostile)('rejects hostile frame %s: no service call, no prisma call, no error event, logged type at most 64 chars', async (_n, text) => {
    const c = connect(nextUser('hh-'));
    c.raw(text);
    await flush();
    await flush();
    for (const fn of [sendMessage, editMessage, deleteMessage, setReaction, removeReaction, updateReadReceipt]) expect(fn).not.toHaveBeenCalled();
    expect(p.conversationParticipant.findMany).not.toHaveBeenCalled();
    expect(p.directMessage.findUnique).not.toHaveBeenCalled();
    expect(c.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"error"'));
    const rej = (logger.warn as any).mock.calls.find((a: any[]) => a[1] === 'Chat WS frame rejected');
    expect(rej).toBeDefined();
    const t = rej[0].type;
    expect(t === undefined || String(t).length <= 64).toBe(true);
  });
});

describe('frame schema: non-string type', () => {
  const deep = 20000;
  const cases: [string, string][] = [
    ['type {toString:1}', '{"type":{"toString":1}}'],
    ['type nested 20000 deep', `{"type":${'['.repeat(deep)}${']'.repeat(deep)}}`],
    ['type null', '{"type":null}'],
    ['type 42', '{"type":42}'],
  ];
  it.each(cases)('%s: no error event, no service call, no prisma call, warn with type undefined', async (_n, text) => {
    const c = connect(nextUser('nt-'));
    c.raw(text);
    await flush();
    await flush();
    for (const fn of [sendMessage, editMessage, deleteMessage, setReaction, removeReaction, updateReadReceipt]) expect(fn).not.toHaveBeenCalled();
    expect(p.conversationParticipant.findMany).not.toHaveBeenCalled();
    expect(c.ws.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"error"'));
    const rej = (logger.warn as any).mock.calls.find((a: any[]) => a[1] === 'Chat WS frame rejected');
    expect(rej).toBeDefined();
    expect(rej[0].type).toBeUndefined();
  });
});

describe('handler error mapping', () => {
  it('an AppError reaches the sender as its key; any other error as errors.common.internalError', async () => {
    const c = connect('em1');
    (editMessage as any).mockRejectedValueOnce(new AppError(404, 'errors.chat.messageNotFound'));
    c.message({ type: 'message:edit', messageId: M1, content: 'x' });
    await flush();
    expect(c.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'error', message: 'errors.chat.messageNotFound' }));
    (editMessage as any).mockRejectedValueOnce(new Error('prisma boom'));
    c.message({ type: 'message:edit', messageId: M1, content: 'x' });
    await flush();
    expect(c.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'error', message: 'errors.common.internalError' }));
  });
});

describe('disconnectUserChat', () => {
  it("terminates only that user's sockets", () => {
    const a1 = connect('dc1');
    const a2 = connect('dc1');
    const b = connect('dc2');
    disconnectUserChat('dc1');
    expect(a1.ws.terminate).toHaveBeenCalledTimes(1);
    expect(a2.ws.terminate).toHaveBeenCalledTimes(1);
    expect(b.ws.terminate).not.toHaveBeenCalled();
  });

  it('a socket whose terminate throws does not stop the others; nothing is thrown', () => {
    const a1 = connect('dc3');
    const a2 = connect('dc3');
    const a3 = connect('dc3');
    (a1.ws.terminate as any).mockImplementation(() => { throw new Error('boom'); });
    expect(() => disconnectUserChat('dc3')).not.toThrow();
    expect(a2.ws.terminate).toHaveBeenCalledTimes(1);
    expect(a3.ws.terminate).toHaveBeenCalledTimes(1);
  });

  it('with no sockets is a no-op', () => {
    expect(() => disconnectUserChat('nobody')).not.toThrow();
  });
});

describe('real socket', () => {
  let server: http.Server;
  let port: number;
  let uncaught: ReturnType<typeof vi.fn>;
  beforeEach(async () => {
    uncaught = vi.fn();
    process.on('uncaughtException', uncaught);
    server = http.createServer();
    server.on('upgrade', (req, socket, head) => {
      chatWss.handleUpgrade(req, socket, head, (ws: any) => { ws.__userId = 'real1'; chatWss.emit('connection', ws); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterEach(async () => {
    process.off('uncaughtException', uncaught);
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
  });

  // Server frames here are short (<126 bytes): walk them looking for opcode 8 (close).
  function hasCloseFrame(b: Buffer): boolean {
    for (let i = 0; i + 2 <= b.length; i += 2 + (b[i + 1] & 0x7f)) if ((b[i] & 0x0f) === 8) return true;
    return false;
  }

  // Completes the HTTP upgrade by hand, then writes `bytes`; resolves with the first bytes the server sends back.
  function attack(bytes: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1');
      let upgraded = false;
      let buf = Buffer.alloc(0);
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('no close frame')); }, 3000);
      sock.on('connect', () => sock.write(
        'GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'));
      sock.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        const end = buf.indexOf('\r\n\r\n');
        if (!upgraded && end >= 0) {
          upgraded = true;
          buf = buf.subarray(end + 4);
          sock.write(bytes);
        }
        if (upgraded && hasCloseFrame(buf)) { clearTimeout(timer); sock.destroy(); resolve(buf); }
      });
      sock.on('error', () => undefined);
    });
  }
  const gone = async () => { for (let i = 0; i < 50 && isUserOnline('real1'); i++) await new Promise((r) => setTimeout(r, 20)); };

  it('an unmasked frame (bytes 81 02 68 69) closes the socket and raises no uncaughtException', async () => {
    await attack(Buffer.from([0x81, 0x02, 0x68, 0x69]));
    await gone();
    await flush();
    expect(uncaught).not.toHaveBeenCalled();
    expect(isUserOnline('real1')).toBe(false);
  });

  it('a frame over 1 MiB closes the socket, process alive, userConnections cleaned', async () => {
    const hdr = Buffer.alloc(14);
    hdr[0] = 0x81; hdr[1] = 0x80 | 127;
    hdr.writeBigUInt64BE(BigInt(1024 * 1024 + 1), 2);
    await attack(hdr);
    await gone();
    await flush();
    expect(uncaught).not.toHaveBeenCalled();
    expect(isUserOnline('real1')).toBe(false);
  });
});
