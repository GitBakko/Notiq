/* eslint-disable @typescript-eslint/no-var-requires */
import jwt from 'jsonwebtoken';
import logger from './utils/logger';
import { sendMessage, editMessage, deleteMessage, setReaction, removeReaction, updateReadReceipt } from './services/chat-direct.service';
import { createNotification } from './services/notification.service';
import prisma from './plugins/prisma';
import { AppError } from './utils/errors';
import { z } from 'zod';

// Use require to avoid DOM WebSocket type collision (dom lib in tsconfig)
const { WebSocketServer, WebSocket: WsWebSocket } = require('ws') as {
  WebSocketServer: new (opts: { noServer: boolean; maxPayload: number }) => WsServer;
  WebSocket: { OPEN: number };
};

// Minimal ws type definitions (avoids @types/ws dependency)
// ws loaded via require() without @types/ws — minimal hand-rolled interface uses any
/* eslint-disable @typescript-eslint/no-explicit-any */
interface WsSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  terminate(): void;
  on(event: string, handler: (...args: any[]) => void): void;
}

interface WsServer {
  on(event: 'connection', handler: (ws: WsSocket) => void): void;
  handleUpgrade(request: any, socket: any, head: any, callback: (ws: WsSocket) => void): void;
  emit(event: string, ...args: any[]): void;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const JWT_SECRET = process.env.JWT_SECRET || '';

// ─── State ─────────────────────────────────────────────────
const chatWss: WsServer = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
const userConnections = new Map<string, Set<WsSocket>>();
const MAX_CONNECTIONS_PER_USER = 5;

// Track which conversation each user is actively viewing (for notification tiers)
const userActiveConversation = new Map<string, string>(); // userId → conversationId

// Anti-spam: debounce push notifications per user (max 1 push per 30s per sender)
const lastPushSent = new Map<string, number>(); // `${recipientId}:${senderId}` → timestamp
const PUSH_DEBOUNCE_MS = 30_000; // 30 seconds

// Every inbound frame is validated here; an invalid frame is dropped and logged (no error event to the client).
// Unknown extra keys are stripped (the client sends an extra conversationId on message:delete).
const frameId = z.string().uuid();
const conversationFrame = <T extends string>(type: T) => z.object({ type: z.literal(type), conversationId: frameId });
const frameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message:send'), conversationId: frameId, content: z.string().min(1), replyToId: frameId.nullish(), tempId: z.string().max(64).optional() }),
  z.object({ type: z.literal('message:edit'), messageId: frameId, content: z.string().min(1) }),
  z.object({ type: z.literal('message:delete'), messageId: frameId }),
  z.object({ type: z.literal('reaction:set'), messageId: frameId, emoji: z.string().min(1).max(32) }),
  z.object({ type: z.literal('reaction:remove'), messageId: frameId }),
  conversationFrame('typing:start'), conversationFrame('typing:stop'), conversationFrame('read:update'),
  conversationFrame('conversation:focus'), conversationFrame('conversation:blur'),
]);
type ChatFrame = z.infer<typeof frameSchema>;

// ─── Helpers ───────────────────────────────────────────────

function getUserId(ws: WsSocket): string | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (ws as any).__userId;
}

function isUserOnline(userId: string): boolean {
  const conns = userConnections.get(userId);
  return !!conns && conns.size > 0;
}

// Broadcast to all connections of a specific user
function broadcastToUser(userId: string, event: object) {
  const conns = userConnections.get(userId);
  if (!conns) return;
  const data = JSON.stringify(event);
  for (const ws of conns) {
    if (ws.readyState === WsWebSocket.OPEN) {
      ws.send(data);
    }
  }
}

// Broadcast to all participants of a conversation (except excludeUserId)
async function broadcastToConversation(conversationId: string, event: object, excludeUserId?: string, requireMember?: string) {
  // Prisma drops an undefined filter and would match every conversation: fail closed
  if (typeof conversationId !== 'string' || conversationId === '') return;
  const participants = await prisma.conversationParticipant.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  if (requireMember && !participants.some((p) => p.userId === requireMember)) return;
  const data = JSON.stringify(event);
  for (const p of participants) {
    if (p.userId === excludeUserId) continue;
    const conns = userConnections.get(p.userId);
    if (!conns) continue;
    for (const ws of conns) {
      if (ws.readyState === WsWebSocket.OPEN) {
        ws.send(data);
      }
    }
  }
}

// Get online status of friends for a user
async function getOnlineFriendIds(userId: string): Promise<string[]> {
  const friends = await prisma.friendship.findMany({
    where: {
      OR: [{ userAId: userId }, { userBId: userId }],
      status: 'ACTIVE',
    },
    select: { userAId: true, userBId: true },
  });
  return friends
    .map(f => f.userAId === userId ? f.userBId : f.userAId)
    .filter(id => isUserOnline(id));
}

// ─── Connection lifecycle ──────────────────────────────────

chatWss.on('connection', (ws: WsSocket) => {
  const userId = getUserId(ws);
  // ws 8 closes the socket itself after a receiver error; without a listener the 'error' event would crash the process
  ws.on('error', (err: unknown) => logger.warn({ err, userId }, 'Chat WS socket error'));
  if (!userId) { ws.close(4001, 'Not authenticated'); return; }

  // Track connection
  let conns = userConnections.get(userId);
  if (!conns) { conns = new Set(); userConnections.set(userId, conns); }

  if (conns.size >= MAX_CONNECTIONS_PER_USER) {
    ws.close(4002, 'Too many connections');
    return;
  }
  conns.add(ws);

  // Send initial online friends list
  getOnlineFriendIds(userId).then(onlineFriends => {
    if (ws.readyState === WsWebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'presence:init', onlineFriends }));
    }
  }).catch((err) => logger.warn({ err, userId }, 'Chat presence update failed'));

  // Broadcast online status to friends
  broadcastPresence(userId, true).catch((err) => logger.warn({ err, userId }, 'Chat presence update failed'));

  // Heartbeat
  const heartbeat = setInterval(() => {
    if (ws.readyState === WsWebSocket.OPEN) ws.ping();
  }, 30000);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ws.on('pong', () => { (ws as any).__alive = true; });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (ws as any).__alive = true;

  // Message handler
  ws.on('message', (raw: unknown) => {
    onFrame(ws, userId, raw).catch((err) => logger.error({ err, userId }, 'Chat WS frame handler rejected'));
  });

  // Disconnect
  ws.on('close', () => {
    clearInterval(heartbeat);
    conns?.delete(ws);
    if (conns?.size === 0) {
      userConnections.delete(userId);
      userActiveConversation.delete(userId);
      broadcastPresence(userId, false).catch((err) => logger.warn({ err, userId }, 'Chat presence update failed'));
    }
  });
});

// ─── Presence ──────────────────────────────────────────────

async function broadcastPresence(userId: string, isOnline: boolean) {
  const event = { type: 'presence:update', userId, isOnline };

  // Get ALL friends (not just online) so offline notifications reach everyone connected
  const friends = await prisma.friendship.findMany({
    where: { OR: [{ userAId: userId }, { userBId: userId }], status: 'ACTIVE' },
    select: { userAId: true, userBId: true },
  });
  for (const f of friends) {
    const fId = f.userAId === userId ? f.userBId : f.userAId;
    broadcastToUser(fId, event);
  }
}

// Tiered notifications for a new direct message (non-critical: failures are swallowed)
export async function notifyNewDirectMessage(
  conversationId: string,
  senderId: string,
  msg: { id: string; sender?: { name?: string | null; email?: string | null } | null },
  content: string,
) {
  try {
    const senderName = msg.sender?.name || msg.sender?.email || 'Someone';
    const participants = await prisma.conversationParticipant.findMany({
      where: { conversationId, userId: { not: senderId } },
      select: { userId: true },
    });
    for (const p of participants) {
      const activeConv = userActiveConversation.get(p.userId);
      if (activeConv === conversationId) {
        // Tier 1: User is viewing THIS conversation → no notification (they see it live)
        continue;
      }
      if (isUserOnline(p.userId)) {
        // Tier 2: User is online but in another chat/page → WS event handles sound+badge
        // (the message:new broadcast already went out above — frontend handles the sound)
        continue;
      }
      // Tier 3: User is offline → push notification with anti-spam debounce
      const debounceKey = `${p.userId}:${senderId}`;
      const lastSent = lastPushSent.get(debounceKey) || 0;
      if (Date.now() - lastSent > PUSH_DEBOUNCE_MS) {
        lastPushSent.set(debounceKey, Date.now());
        createNotification(p.userId, 'CHAT_MESSAGE', senderName, content.slice(0, 100), {
          conversationId, messageId: msg.id,
          localizationKey: 'notifications.chatMessage', localizationArgs: { senderName },
        }).catch(() => {});
      }
    }
  } catch (err) {
    logger.warn({ err }, 'notifyNewDirectMessage failed');
  }
}

// ─── Message router ────────────────────────────────────────

// Single guarded entry point: parse, validate, dispatch. Every promise is awaited in this try.
async function onFrame(ws: WsSocket, userId: string, raw: unknown) {
  let type: string | undefined;
  try {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      parsed = undefined;
    }
    const parsedType = (parsed as { type?: unknown } | null | undefined)?.type;
    type = typeof parsedType === 'string' ? parsedType.slice(0, 64) : undefined;
    const result = frameSchema.safeParse(parsed);
    if (!result.success) {
      logger.warn({ userId, type }, 'Chat WS frame rejected');
      return;
    }
    await handleMessage(ws, userId, result.data);
  } catch (err) {
    logger.error({ err, type, userId }, 'Chat WS message handler error');
    try {
      if (ws.readyState === WsWebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'error', message: err instanceof AppError ? err.message : 'errors.common.internalError' }));
      }
    } catch (sendErr) {
      logger.warn({ err: sendErr, userId }, 'Chat WS error reply failed');
    }
  }
}

async function handleMessage(ws: WsSocket, userId: string, data: ChatFrame) {
  switch (data.type) {
    case 'message:send': {
      const msg = await sendMessage(data.conversationId, userId, {
        content: data.content,
        replyToId: data.replyToId ?? undefined,
      });
      // Acknowledge to sender with DB-assigned ID
      ws.send(JSON.stringify({ type: 'message:ack', tempId: data.tempId, message: msg }));
      // Broadcast to others
      await broadcastToConversation(data.conversationId, { type: 'message:new', message: msg }, userId);
      // Tiered notifications for participants
      await notifyNewDirectMessage(data.conversationId, userId, msg, data.content);
      break;
    }
    case 'message:edit': {
      const edited = await editMessage(data.messageId, userId, data.content);
      await broadcastToConversation(edited.conversationId, {
        type: 'message:edited', messageId: edited.id, content: edited.content, editedAt: edited.editedAt,
      });
      break;
    }
    case 'message:delete': {
      const deletedId = await deleteMessage(data.messageId, userId);
      // Need conversationId — get from message
      const msg = await prisma.directMessage.findUnique({ where: { id: data.messageId }, select: { conversationId: true } });
      if (msg) {
        await broadcastToConversation(msg.conversationId, { type: 'message:deleted', messageId: deletedId });
      }
      break;
    }
    case 'reaction:set': {
      const reactions = await setReaction(data.messageId, userId, data.emoji);
      const rMsg = await prisma.directMessage.findUnique({ where: { id: data.messageId }, select: { conversationId: true } });
      if (rMsg) {
        await broadcastToConversation(rMsg.conversationId, { type: 'reaction:updated', messageId: data.messageId, reactions });
      }
      break;
    }
    case 'reaction:remove': {
      const reactions = await removeReaction(data.messageId, userId);
      const rmMsg = await prisma.directMessage.findUnique({ where: { id: data.messageId }, select: { conversationId: true } });
      if (rmMsg) {
        await broadcastToConversation(rmMsg.conversationId, { type: 'reaction:updated', messageId: data.messageId, reactions });
      }
      break;
    }
    case 'typing:start':
    case 'typing:stop': {
      await broadcastToConversation(data.conversationId, {
        type: 'typing:indicator',
        conversationId: data.conversationId,
        userId,
        isTyping: data.type === 'typing:start',
      }, userId, userId);
      break;
    }
    case 'read:update': {
      await updateReadReceipt(data.conversationId, userId);
      await broadcastToConversation(data.conversationId, {
        type: 'read:receipt',
        conversationId: data.conversationId,
        userId,
        lastReadAt: new Date().toISOString(),
      }, userId);
      break;
    }
    case 'conversation:focus': {
      // Track which conversation the user is actively viewing
      userActiveConversation.set(userId, data.conversationId);
      break;
    }
    case 'conversation:blur': {
      // User left the conversation view
      if (userActiveConversation.get(userId) === data.conversationId) {
        userActiveConversation.delete(userId);
      }
      break;
    }
  }
}

/** Ends every open chat socket of a user (password reset/change, account deletion). */
export function disconnectUserChat(userId: string): void {
  for (const ws of [...(userConnections.get(userId) ?? [])]) {
    try {
      ws.terminate();
    } catch (err) {
      logger.error({ err, userId }, 'disconnectUserChat failed');
    }
  }
}

// ─── Authentication ────────────────────────────────────────

async function authenticateFromUrl(url: string): Promise<string | null> {
  let decoded: { id?: string; userId?: string; tokenVersion?: number };
  try {
    const token = new URL(url, 'http://localhost').searchParams.get('token');
    if (!token) return null;
    decoded = jwt.verify(token, JWT_SECRET) as typeof decoded;
  } catch {
    return null;
  }
  const userId = decoded.id || decoded.userId;
  if (!userId) return null;
  // Same rule as the REST authenticate decorator and hocuspocus.ts. A DB error rejects; the caller answers 503.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { tokenVersion: true } });
  if (!user || (decoded.tokenVersion !== undefined && user.tokenVersion !== decoded.tokenVersion)) return null;
  return userId;
}

// ─── Exports ───────────────────────────────────────────────

export { chatWss, isUserOnline, broadcastToUser, broadcastToConversation, authenticateFromUrl };
