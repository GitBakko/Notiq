import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fastify, { FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';

vi.mock('../plugins/prisma', () => ({
  default: { user: { findUnique: vi.fn() } },
}));
vi.mock('../utils/lastActive', () => ({ touchLastActive: vi.fn() }));

import prisma from '../plugins/prisma';
import { touchLastActive } from '../utils/lastActive';
import { authenticate } from '../utils/authenticate';

const findUnique = prisma.user.findUnique as unknown as ReturnType<typeof vi.fn>;
const touch = touchLastActive as unknown as ReturnType<typeof vi.fn>;

describe('authenticate', () => {
  let app: FastifyInstance;
  let handler: ReturnType<typeof vi.fn>;
  let logged: string[];

  beforeEach(async () => {
    vi.clearAllMocks();
    logged = [];
    handler = vi.fn(async () => ({ ok: true }));
    app = fastify({
      logger: { level: 'error', stream: { write: (s: string) => { logged.push(s); } } },
    });
    app.register(jwt, { secret: 'test-secret' });
    app.get('/p', { onRequest: [authenticate] }, handler);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const call = (token?: string) =>
    app.inject({ method: 'GET', url: '/p', headers: token ? { authorization: `Bearer ${token}` } : {} });
  const sign = (payload: Record<string, unknown>) => app.jwt.sign({ id: 'u1', email: 'a@b.c', role: 'USER', ...payload });

  it('401 unauthorized without token or with invalid token, no DB lookup', async () => {
    for (const res of [await call(), await call('garbage')]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ message: 'auth.errors.unauthorized' });
    }
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('401 tokenInvalidated on tokenVersion mismatch', async () => {
    findUnique.mockResolvedValue({ tokenVersion: 2 });
    const res = await call(sign({ tokenVersion: 1 }));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ message: 'auth.errors.tokenInvalidated' });
    expect(touch).not.toHaveBeenCalled();
  });

  it('401 tokenInvalidated when user not found', async () => {
    findUnique.mockResolvedValue(null);
    const res = await call(sign({ tokenVersion: 1 }));
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ message: 'auth.errors.tokenInvalidated' });
  });

  it('503 and logs when the DB lookup fails; no touch, handler not run', async () => {
    findUnique.mockRejectedValue(new Error('db down'));
    const res = await call(sign({ tokenVersion: 1 }));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ message: 'errors.common.serviceUnavailable' });
    expect(logged.join('')).toContain('tokenVersion lookup failed');
    expect(touch).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('200, handler runs and touchLastActive called once on valid token', async () => {
    findUnique.mockResolvedValue({ tokenVersion: 1 });
    const res = await call(sign({ tokenVersion: 1 }));
    expect(res.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(touch).toHaveBeenCalledTimes(1);
    expect(touch.mock.calls[0][0]).toBe('u1');
  });

  it('200 without DB lookup when token has no tokenVersion', async () => {
    const res = await call(sign({}));
    expect(res.statusCode).toBe(200);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
