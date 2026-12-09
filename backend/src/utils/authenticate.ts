import type { FastifyReply, FastifyRequest } from 'fastify';
import prisma from '../plugins/prisma';
import { touchLastActive } from './lastActive';

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({ message: 'auth.errors.unauthorized' });
  }
  // Verify tokenVersion is still valid
  if (request.user.tokenVersion !== undefined) {
    let user: { tokenVersion: number } | null;
    try {
      user = await prisma.user.findUnique({ where: { id: request.user.id }, select: { tokenVersion: true } });
    } catch (err) {
      // A DB failure is not an auth failure: a 401 makes the client log the user out.
      request.log.error({ err }, 'authenticate: tokenVersion lookup failed');
      return reply.code(503).send({ message: 'errors.common.serviceUnavailable' });
    }
    if (!user || user.tokenVersion !== request.user.tokenVersion) {
      return reply.code(401).send({ message: 'auth.errors.tokenInvalidated' });
    }
  }
  // Only a request that passed every check counts as activity.
  touchLastActive(request.user.id, request.log);
}
