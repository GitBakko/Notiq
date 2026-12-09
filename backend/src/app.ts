import 'dotenv/config';
import fastify, { FastifyRequest, FastifyReply } from 'fastify';
import prisma from './plugins/prisma';
import { AppError, isPrismaError } from './utils/errors';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';

import { metrics } from './utils/metrics';
import { authenticate } from './utils/authenticate';
import authRoutes from './routes/auth';
import notebookRoutes from './routes/notebooks';
import noteRoutes from './routes/notes';
import tagRoutes from './routes/tags';
import { attachmentRoutes } from './routes/attachments';
import publicRoutes from './routes/public';
import sharingRoutes from './routes/sharing';
import userRoutes from './routes/user';
import notificationRoutes from './routes/notification.routes';
import chatRoutes from './routes/chat';
import adminRoutes from './routes/admin';
import inviteRoutes, { adminInviteRoutes, publicInviteRoutes } from './routes/invite';
import importRoutes from './routes/import';
import searchRoutes from './routes/search';
import aiRoutes from './routes/ai';
import groupRoutes from './routes/groups';
import urlMetadataRoutes from './routes/url-metadata';
import taskListRoutes from './routes/tasklists';
import kanbanRoutes from './routes/kanban';
import healthRoutes from './routes/health';
import announcementRoutes, { adminAnnouncementRoutes } from './routes/announcements';
import friendshipRoutes from './routes/friendships';
import chatDirectRoutes from './routes/chat-direct';
import vaultRoutes from './routes/vault';
import { REDACT_PATHS } from './utils/logger';
import { pepperStatus } from './services/vault.service';
import { clientIpKey } from './utils/clientIpKey';


// ... ensure start
import './types';

const server = fastify({
  logger: { redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } },
  // Solo il proxy locale (IIS ARR su loopback) è fidato: X-Forwarded-For si legge da destra
  // fermandosi al primo indirizzo non loopback, quindi un "127.0.0.1" iniettato dal client
  // non basta più a finire nell'allowList del rate limit.
  trustProxy: 'loopback',
});

// Plugins
server.register(cors, {
  origin: process.env.CORS_ORIGIN?.split(',') || ['http://localhost:5173'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
});

// Security headers
server.addHook('onSend', (request, reply, payload, done) => {
  reply.header('X-Frame-Options', 'DENY');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  reply.header('X-XSS-Protection', '1; mode=block');
  reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  reply.header('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
  reply.header('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",       // Tailwind + TipTap inject styles
    "img-src 'self' data: https: blob:",       // avatars, inline images, external link previews
    "font-src 'self'",
    "connect-src 'self' wss: ws:",             // WebSocket for Hocuspocus collab
    "media-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
  ].join('; '));
  done();
});

// Global error handler — maps typed errors to HTTP responses
server.setErrorHandler((error, request, reply) => {
  // Typed application errors (AppError hierarchy)
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({ message: error.message });
  }

  // Zod validation errors (thrown by schema.parse in routes)
  if (error instanceof Error && error.name === 'ZodError') {
    return reply.status(400).send({
      message: 'errors.common.validationError',
      details: (error as { issues?: unknown }).issues,
    });
  }

  // Prisma P2025 — record not found (unhandled by service)
  if (isPrismaError(error, 'P2025')) {
    return reply.status(404).send({ message: 'errors.common.recordNotFound' });
  }

  // Fastify validation errors (schema validation)
  if (error !== null && typeof error === 'object' && 'validation' in error) {
    return reply.status(400).send({ message: error instanceof Error ? error.message : 'errors.common.validationError' });
  }

  // HTTP errors carrying an explicit client-error status (e.g. @fastify/rate-limit 429).
  // [BACKUP] 2026-06-18 — previously fell straight through to the 500 fallback, which
  // masked rate-limit 429s as 500s. That made the frontend treat throttling as a server
  // error and retry hard, snowballing into a request storm. Preserve the real 4xx status
  // so clients can back off correctly.
  const httpStatus = (error as { statusCode?: number } | null)?.statusCode;
  if (typeof httpStatus === 'number' && httpStatus >= 400 && httpStatus < 500) {
    return reply.status(httpStatus).send({ message: error instanceof Error ? error.message : 'errors.common.error' });
  }

  // Fallback — log and return 500
  request.log.error({ err: error }, 'Unhandled error');
  return reply.status(500).send({ message: 'errors.common.internalError' });
});

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is required');
  process.exit(1);
}
server.register(jwt, { secret: JWT_SECRET });

server.register(rateLimit, {
  global: true,
  // [BACKUP] 2026-06-18 — was max:100. Too low for an offline-first SPA: a single user's
  // initial load + syncPull legitimately fetches notes+notebooks+tags+tasklists+shares plus
  // ONE GET per kanban board (24+ boards), easily exceeding 100/min/IP → 429 → (masked) 500
  // → retry storm that wedged the whole kanban. 600/min (~10 req/s sustained) gives normal
  // app traffic headroom; sensitive write endpoints keep their stricter per-route limits.
  max: 600,
  timeWindow: '1 minute',
  keyGenerator: clientIpKey,
  allowList: ['127.0.0.1', '::1'], // localhost exempt (health checks, internal)
  // i18n key instead of the plugin's English text; a route-level builder (vault) still wins.
  errorResponseBuilder: (_req, context) => new AppError(context.statusCode, 'errors.common.rateLimited'),
});

import path from 'path';
import fs from 'fs';

// Safe MIME type map — prevents MIME injection via malicious file extensions
const IMAGE_MIME_MAP: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
};
const ATTACHMENT_MIME_MAP: Record<string, string> = {
  ...IMAGE_MIME_MAP,
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv',
};

function safeImageType(filename: string): string {
  const ext = path.extname(filename).slice(1).toLowerCase();
  return IMAGE_MIME_MAP[ext] || 'application/octet-stream';
}

function serveFile(filepath: string, contentType: string, request: FastifyRequest, reply: FastifyReply) {
  const stream = fs.createReadStream(filepath);
  stream.on('error', (err) => {
    request.log.warn({ err, filepath }, 'File stream error');
    if (!reply.raw.headersSent) {
      reply.code(404).send({ message: 'errors.common.notFound' });
    }
  });
  return reply.type(contentType).send(stream);
}

server.register(fastifyMultipart, {
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  }
});

// [BACKUP] 2026-12-09 — rispondeva 401 a qualsiasi errore, anche del DB (logout del client). Spostato in utils/authenticate.ts.
// server.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
//   try {
//     await request.jwtVerify();
//     // Verify tokenVersion is still valid
//     if (request.user.tokenVersion !== undefined) {
//       const user = await prisma.user.findUnique({
//         where: { id: request.user.id },
//         select: { tokenVersion: true }
//       });
//       if (!user || user.tokenVersion !== request.user.tokenVersion) {
//         return reply.code(401).send({ message: 'auth.errors.tokenInvalidated' });
//       }
//     }
//     // Only a request that passed every check counts as activity.
//     touchLastActive(request.user.id, request.log);
//   } catch (err) {
//     return reply.code(401).send({ message: 'auth.errors.unauthorized' });
//   }
// });
server.decorate('authenticate', authenticate);


// [BACKUP] 2026-09-29 — D1: questo hook onRequest globale girava prima di fastify.authenticate, quindi request.user era sempre undefined e lastActiveAt non veniva mai scritto. Spostato dentro il decorator authenticate (utils/lastActive.ts).

// Request metrics collection (in-memory, rolling 60-min window)
server.addHook('onResponse', (request, reply, done) => {
  const route = request.routeOptions?.url || request.url;
  metrics.recordRequest(route, request.method, reply.statusCode, reply.elapsedTime);
  done();
});

// Routes
server.register(authRoutes, { prefix: '/api/auth' });
server.register(notebookRoutes, { prefix: '/api/notebooks' });
server.register(noteRoutes, { prefix: '/api/notes' });
server.register(tagRoutes, { prefix: '/api/tags' });
server.register(attachmentRoutes, { prefix: '/api/attachments' });
server.register(publicRoutes, { prefix: '/api/public' });
server.register(sharingRoutes, { prefix: '/api/share' });

server.register(userRoutes, { prefix: '/api/user' });
server.register(notificationRoutes, { prefix: '/api/notifications' });
server.register(chatRoutes, { prefix: '/api/chat' });
server.register(adminRoutes, { prefix: '/api/admin' });
server.register(inviteRoutes, { prefix: '/api/invites' });
server.register(adminInviteRoutes, { prefix: '/api/admin' });
server.register(publicInviteRoutes, { prefix: '/api/auth' });
server.register(importRoutes, { prefix: '/api/import' });
server.register(searchRoutes, { prefix: '/api/search' });
server.register(aiRoutes, { prefix: '/api/ai' });
server.register(groupRoutes, { prefix: '/api/groups' });
server.register(friendshipRoutes, { prefix: '/api/friends' });
server.register(chatDirectRoutes, { prefix: '/api/chat-direct' });
server.register(urlMetadataRoutes, { prefix: '/api/url-metadata' });
server.register(taskListRoutes, { prefix: '/api/tasklists' });
server.register(kanbanRoutes, { prefix: '/api/kanban' });
server.register(announcementRoutes, { prefix: '/api/announcements' });
server.register(adminAnnouncementRoutes, { prefix: '/api/admin/announcements' });
server.register(vaultRoutes, { prefix: '/api/vault' });
server.register(healthRoutes);

// Uploads base directory — consistent with attachment.service.ts
const UPLOADS_DIR = path.join(__dirname, '../uploads');

// Public avatar serving (no auth required)
server.get('/uploads/avatars/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'avatars', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  return serveFile(filepath, safeImageType(safeName), request, reply);
});

// Public group avatar serving (no auth required)
server.get('/uploads/groups/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'groups', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  return serveFile(filepath, safeImageType(safeName), request, reply);
});

// Public kanban board avatar serving (no auth required)
server.get('/uploads/kanban/avatars/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'kanban', 'avatars', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  return serveFile(filepath, safeImageType(safeName), request, reply);
});

// Public kanban board cover serving (no auth required)
server.get('/uploads/kanban/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'kanban', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  return serveFile(filepath, safeImageType(safeName), request, reply);
});

// Chat file serving — looks up original filename from DB for Content-Disposition
server.get('/uploads/chat/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'chat', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  const ext = path.extname(safeName).slice(1).toLowerCase();
  const contentType = ATTACHMENT_MIME_MAP[ext] || 'application/octet-stream';
  // Look up original filename for proper download name
  const chatFile = await prisma.chatFile.findFirst({ where: { url: `/uploads/chat/${safeName}` }, select: { filename: true } });
  if (chatFile?.filename) {
    reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(chatFile.filename)}"`);
  }
  return serveFile(filepath, contentType, request, reply);
});

server.get('/uploads/chat/thumbs/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, 'chat', 'thumbs', safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  return serveFile(filepath, safeImageType(safeName), request, reply);
});

// Attachment file serving (note attachments stored in uploads root)
server.get('/uploads/:filename', async (request, reply) => {
  const { filename } = request.params as { filename: string };
  const safeName = path.basename(filename);
  const filepath = path.join(UPLOADS_DIR, safeName);
  if (!fs.existsSync(filepath)) return reply.code(404).send({ message: 'errors.common.notFound' });
  const ext = path.extname(safeName).slice(1).toLowerCase();
  const contentType = ATTACHMENT_MIME_MAP[ext] || 'application/octet-stream';
  return serveFile(filepath, contentType, request, reply);
});

import { hocuspocus } from './hocuspocus';
import { chatWss, authenticateFromUrl } from './chatWebSocket';
import { archiveCompletedCards } from './services/kanban/card.service';
import { runRecoveryJobs } from './services/vaultRecovery.service';
import type { WebSocket } from 'ws';

const start = async () => {
  try {
    // Loopback by default (prod: IIS ARR on the same host); Docker sets HOST=0.0.0.0.
    await server.listen({ port: 3001, host: process.env.HOST || '127.0.0.1' });

    const vaultPepper = pepperStatus();
    server.log.info({ vaultPepper: vaultPepper.status, pepperKeyId: vaultPepper.keyId }, 'vault secrets');

    // Attach WebSocket servers to Fastify HTTP server
    server.server.on('upgrade', (request, socket, head) => {
      server.log.debug('Upgrade request received for: %s', request.url);
      if (request.url === '/ws' || request.url?.startsWith('/ws?')) {
        server.log.debug('Handling upgrade for /ws');
        hocuspocus.webSocketServer.handleUpgrade(request, socket, head, (ws: WebSocket) => {
          hocuspocus.webSocketServer.emit('connection', ws, request);
        });
      } else if (request.url === '/chat-ws' || request.url?.startsWith('/chat-ws?')) {
        // [BACKUP] 2026-12-09 — auth sincrona senza controllo di tokenVersion: un token revocato apriva la chat.
        // const userId = authenticateFromUrl(request.url);
        // if (!userId) {
        //   socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        //   socket.destroy();
        //   return;
        // }
        // chatWss.handleUpgrade(request, socket, head, (ws) => {
        //   // Attach userId before emitting connection
        //   // eslint-disable-next-line @typescript-eslint/no-explicit-any
        //   (ws as any).__userId = userId;
        //   chatWss.emit('connection', ws);
        // });
        // Auth is async now (tokenVersion lookup). Until ws owns the socket, a client reset must not be an unhandled 'error'.
        const onSocketError = () => socket.destroy();
        socket.on('error', onSocketError);
        const refuse = (status: string) => { if (!socket.destroyed) { socket.write(`HTTP/1.1 ${status}\r\n\r\n`); socket.destroy(); } };
        authenticateFromUrl(request.url).then((userId) => {
          if (socket.destroyed) return; // client left during the lookup
          if (!userId) return refuse('401 Unauthorized');
          socket.off('error', onSocketError); // ws attaches its own handler
          chatWss.handleUpgrade(request, socket, head, (ws) => {
            // Attach userId before emitting connection
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (ws as any).__userId = userId;
            chatWss.emit('connection', ws);
          });
        }, (err) => {
          // DB failure is not an auth failure: 503, the client retries with backoff.
          server.log.error({ err }, 'chat-ws auth lookup failed');
          refuse('503 Service Unavailable');
        }).catch((err) => { server.log.error({ err }, 'chat-ws upgrade failed'); socket.destroy(); });
      } else {
        socket.destroy(); // no WebSocket endpoint on this path
      }
    });

    // Hourly maintenance: archive cards left >=7 days in a completed column.
    // Was previously run inside every GET /api/kanban/boards/:id, i.e. a write on a read path.
    // ponytail: plain unref'd setInterval, same pattern as utils/metrics.ts:57-61. Two known
    // ceilings, both accepted: under pm2 cluster mode every worker schedules its own timer
    // (updateMany is idempotent, so N sweeps converge on the same rows), and the first tick is
    // one hour after boot, so a server restarting more often than hourly never sweeps. The second job
    // (vault recovery, below) is idempotent too: conditional updateMany + AuditLog-deduplicated reminder.
    // Move to a real scheduler with leader election only if a job appears that is not.
    const archiveTimer = setInterval(() => {
      archiveCompletedCards().catch((err) =>
        server.log.error({ err }, 'Scheduled kanban card archive failed')
      );
    }, 60 * 60 * 1000);
    if (archiveTimer.unref) archiveTimer.unref(); // never hold the process open

    // Vault recovery: expiries (approval 7d, code 24h, release 7d) and the reminder 24h before notBefore.
    // Same unref'd setInterval as above: every transition is a conditional updateMany and the reminder is
    // deduplicated by an AuditLog marker, so overlapping workers converge. Expiry is also enforced at read time.
    const recoveryTimer = setInterval(() => {
      runRecoveryJobs().catch((err) =>
        server.log.error({ err }, 'Scheduled vault recovery job failed')
      );
    }, 15 * 60 * 1000);
    if (recoveryTimer.unref) recoveryTimer.unref();

    server.log.info('Server running on port 3001');
    server.log.info('Hocuspocus attached to /ws');
    server.log.info('Chat WebSocket attached to /chat-ws');
    server.log.info('Kanban archive job scheduled (hourly)');
    server.log.info('Vault recovery job scheduled (every 15 min)');
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};

// Graceful shutdown — close connections before exit
async function shutdown(signal: string) {
  server.log.info(`${signal} received, shutting down gracefully`);
  try {
    await server.close();           // stop accepting new requests, finish in-flight
    await prisma.$disconnect();     // close DB connection pool
    server.log.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    server.log.error({ err }, 'Error during shutdown');
    process.exit(1);
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.log.info('Starting server...');
start();
