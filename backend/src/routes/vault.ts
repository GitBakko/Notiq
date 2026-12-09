import crypto from 'crypto';
import { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../utils/errors';
import { clientIpKey } from '../utils/clientIpKey';
import * as vaultService from '../services/vault.service';
import { b64url, pepperStatus, KDF_T_MIN } from '../services/vault.service';
import * as recoveryService from '../services/vaultRecovery.service';
import * as resetService from '../services/vaultReset.service';
import { isVaultE2E } from '../utils/vaultE2e';
import vaultE2eRoutes from './vaultE2e';

const bytes = (v: string) => Buffer.from(v, 'base64url');

const keyringSchema = z.object({
  expectedEpoch: z.number().int().min(0).max(2147483647),
  password: z.string().min(1).max(1024),
  kdf: z.literal('argon2id'),
  kdfParams: z.object({
    m: z.number().int().min(65536).max(1048576),
    t: z.number().int().min(KDF_T_MIN).max(10),
    p: z.literal(1),
  }),
  pinSalt: b64url(16),
  wrappedVkPin: b64url(60),
  authKey: b64url(32),
  serverShare: b64url(32),
  vkSigPub: b64url(91),
  wrappedVkSigKey: b64url([80, 220]),
  escrowBlob: b64url(60),
  sealedRootShare: b64url(157),
  rootKeyId: z.string().min(1).max(64),
  userShareUnderVk: b64url(48),
});

const unlockSchema = z.object({ authKey: b64url(32), rev: z.number().int().min(0).optional() });
const updateSchema = z.object({ payload: z.string().max(65536), vkProof: b64url(64) });
const itemsSchema = z.object({ ids: z.array(z.string().uuid()).max(200).optional(), after: z.string().uuid().optional() });
const migrateSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid(),
        baseHash: z.string().regex(/^[0-9a-f]{64}$/),
        content: z.string().max(2 * 1024 * 1024),
        noteType: z.enum(['NOTE', 'CREDENTIAL']),
      }),
    )
    .min(1)
    .max(200),
});
const finalizeSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });
const NO_CTRL = /^(?:[^\p{Cc}]|[\t\n\r])*$/u; // vieta i caratteri di controllo (NUL, ESC, DEL...) tranne tab, LF, CR: Postgres rifiuta NUL con un 500
const recoveryCreateSchema = z.object({ clientEphPub: b64url(97), reason: z.string().max(500).regex(NO_CTRL).optional() });
const recoveryIdSchema = z.object({ id: z.string().uuid() });
const recoveryCode = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/);
const recoveryConfirmSchema = z.object({ codeA: recoveryCode, codeB: recoveryCode });
const resetConfirmSchema = z.object({ requestId: z.string().uuid(), code: z.string().min(1).max(64), password: z.string().min(1).max(1024) });
const recoveryCompleteSchema = z.object({ payload: z.string().max(65536), vkProof: b64url(64) });
const toB64 = (v: Uint8Array | null) => (v ? Buffer.from(v).toString('base64url') : null);

// Fallimento = 400 fisso, senza issues: il gestore globale di app.ts rimanda gli issues Zod (RT-13).
function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new AppError(400, 'errors.vault.invalidPayload');
  return r.data;
}

function assertP256(der: Buffer) {
  try {
    const k = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (k.asymmetricKeyType === 'ec' && k.asymmetricKeyDetails?.namedCurve === 'prime256v1') return;
  } catch {
    // cade nel 400 sotto
  }
  throw new AppError(400, 'errors.vault.invalidPayload');
}

// Il payload di PUT /keyring e complete e' una stringa opaca firmata: qui se ne legge solo rotate.vkSigPub per il controllo di curva; il resto lo valida il service.
function assertRotateP256(payload: string) {
  let k: unknown;
  try {
    k = (JSON.parse(payload) as { rotate?: { vkSigPub?: unknown } } | null)?.rotate?.vkSigPub;
  } catch {
    return;
  }
  if (k === undefined) return;
  if (typeof k !== 'string' || !/^[A-Za-z0-9_-]+$/.test(k)) throw new AppError(400, 'errors.vault.invalidPayload');
  assertP256(bytes(k));
}

// Per-utente (non per IP spoofabile via X-Forwarded-For); fase onRequest di default: dopo authenticate (hook di istanza), prima del parsing del body.
// perIp: chiave utente+sessione(sid del JWT)+IP per le sole route che la vittima di un JWT rubato deve poter usare (banner, annullo, rotazione Kit, completamento): un bucket condiviso le farebbe esaurire da fuori.
// rateKey: chiave i18n del 429 (altrimenti il messaggio di default del plugin).
const limit = (max: number, timeWindow: string, perIp = false, rateKey?: string) => ({
  config: {
    rateLimit: {
      max, timeWindow, keyGenerator: (req: FastifyRequest) => (perIp ? `${req.user.id}:${req.user.sid ?? ''}:${clientIpKey(req)}` : req.user.id),
      ...(rateKey ? { errorResponseBuilder: () => new AppError(429, rateKey) } : {}),
    },
  },
});
const resetLimit = (max: number, timeWindow: string, perIp = false) => limit(max, timeWindow, perIp, 'errors.vault.resetRateLimited');

export default async function vaultRoutes(fastify: FastifyInstance) {
  // Defense in depth (RT-13): Fastify 5.7.x restituisce gia' un messaggio FST_ERR_CTP costante; questo handler garantisce
  // un body fisso a prescindere da parser/versione, mantenendo lo status originale (413, 415).
  fastify.setErrorHandler((err: Error & { code?: string; statusCode?: number }, _request, reply) => {
    if (err instanceof SyntaxError || String(err.code ?? '').startsWith('FST_ERR_CTP')) {
      return reply.status(err.statusCode ?? 400).send({ message: 'errors.vault.invalidPayload' });
    }
    throw err;
  });
  // Materiale crittografico: mai in cache (browser, proxy, SW), anche sulle risposte di errore.
  fastify.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'no-store');
    return payload;
  });
  fastify.addHook('onRequest', fastify.authenticate);
  fastify.addHook('preHandler', async () => {
    if (pepperStatus().status !== 'ok') throw new AppError(503, 'errors.vault.unavailable');
  });

  // shortcut: 240/min because the vault page fires 7-10 concurrent GET /keyring per load (8 call sites of getKeyring); go back to 60 once the client coalesces them
  fastify.get('/keyring', limit(240, '1 minute', true), async (request) => {
    const keyring = await vaultService.getKeyring(request.user.id);
    return {
      ...keyring,
      openRecovery: await recoveryService.getOpenRecovery(request.user.id),
      kitRotationRequired: await recoveryService.kitRotationRequired(request.user.id, keyring.escrowHash),
      // Solo con un keyring READY: un escrow sigillato con una chiave root ritirata va ri-sigillato (rigenerazione del Kit).
      ...(keyring.status === 'READY' ? { rootKeyRetired: !!keyring.rootKeyId && !vaultService.isRootKey(keyring.rootKeyId) } : {}),
    };
  });

  fastify.post('/keyring', limit(5, '1 hour'), async (request, reply) => {
    const b = parse(keyringSchema, request.body);
    const vkSigPub = bytes(b.vkSigPub);
    assertP256(vkSigPub);
    const result = await vaultService.createKeyring(request.user.id, {
      expectedEpoch: b.expectedEpoch,
      password: b.password,
      kdf: b.kdf,
      kdfParams: b.kdfParams,
      pinSalt: bytes(b.pinSalt),
      wrappedVkPin: bytes(b.wrappedVkPin),
      authKey: bytes(b.authKey),
      serverShare: bytes(b.serverShare),
      vkSigPub,
      wrappedVkSigKey: bytes(b.wrappedVkSigKey),
      escrowBlob: bytes(b.escrowBlob),
      sealedRootShare: bytes(b.sealedRootShare),
      rootKeyId: b.rootKeyId,
      userShareUnderVk: bytes(b.userShareUnderVk),
    });
    return reply.status(201).send(result);
  });

  fastify.post('/unlock', limit(10, '1 minute'), async (request) => {
    const b = parse(unlockSchema, request.body);
    const { serverShare } = await vaultService.unlock(request.user.id, bytes(b.authKey), b.rev);
    return { serverShare: serverShare.toString('base64url') };
  });

  fastify.put('/keyring', limit(10, '1 hour', true), async (request) => {
    const b = parse(updateSchema, request.body);
    assertRotateP256(b.payload);
    return vaultService.updateKeyring(request.user.id, b.payload, bytes(b.vkProof));
  });

  fastify.post('/items', limit(60, '1 minute'), async (request) => {
    const b = parse(itemsSchema, request.body);
    return vaultService.getItems(request.user.id, b);
  });

  fastify.post('/migrate', { bodyLimit: 16 * 1024 * 1024, ...limit(20, '1 minute') }, async (request) => {
    const b = parse(migrateSchema, request.body);
    return vaultService.migrateItems(request.user.id, b.items);
  });

  fastify.post('/finalize', limit(20, '1 minute'), async (request) => {
    const b = parse(finalizeSchema, request.body);
    return vaultService.finalize(request.user.id, b.ids);
  });

  // Recupero con la chiave root (spec §3.2). Il path di complete e' la stringa firmata da verifyVkProof: non cambiarlo.
  fastify.post('/recovery', limit(3, '1 hour'), async (request, reply) => {
    const b = parse(recoveryCreateSchema, request.body);
    const result = await recoveryService.createRecoveryRequest(request.user.id, bytes(b.clientEphPub), b.reason, clientIpKey(request), request.headers['user-agent'] ?? '');
    return reply.status(201).send(result);
  });

  fastify.get('/recovery/:id', limit(60, '1 minute'), async (request) => {
    const { id } = parse(recoveryIdSchema, request.params);
    const r = await recoveryService.getRecovery(request.user.id, id);
    return { ...r, rootShareForClient: toB64(r.rootShareForClient), rootSignature: toB64(r.rootSignature), escrowBlob: toB64(r.escrowBlob) };
  });

  fastify.post('/recovery/:id/confirm', limit(5, '15 minutes'), async (request) => {
    const { id } = parse(recoveryIdSchema, request.params);
    const b = parse(recoveryConfirmSchema, request.body);
    return recoveryService.confirmRecovery(request.user.id, id, b.codeA, b.codeB);
  });

  fastify.delete('/recovery/:id', limit(10, '1 minute', true), async (request) => {
    const { id } = parse(recoveryIdSchema, request.params);
    return recoveryService.cancelRecovery(request.user.id, id);
  });

  fastify.post('/recovery/:id/complete', limit(10, '1 hour', true), async (request) => {
    const { id } = parse(recoveryIdSchema, request.params);
    const b = parse(recoveryCompleteSchema, request.body);
    assertRotateP256(b.payload);
    return recoveryService.completeRecovery(request.user.id, id, b.payload, bytes(b.vkProof));
  });

  // Reset del vault (P3). L'annullo basta col JWT (D4): chi ha perso la password deve poter annullare; per questo e' perIp e mai 401.
  fastify.post('/reset/challenge', resetLimit(5, '1 hour'), async (request) => resetService.createResetChallenge(request.user.id));

  fastify.post('/reset', resetLimit(3, '15 minutes'), async (request) => {
    const b = parse(resetConfirmSchema, request.body);
    return resetService.confirmReset(request.user.id, b.requestId, b.code, b.password);
  });

  fastify.post('/reset/cancel', resetLimit(10, '1 minute', true), async (request) => resetService.cancelReset(request.user.id));

  if (isVaultE2E()) {
    fastify.log.warn('vault E2E hooks enabled: never in production');
    await fastify.register(vaultE2eRoutes);
  }
}
