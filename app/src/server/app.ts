import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request } from 'express';
import { Server, type Socket } from 'socket.io';
import { z, ZodError, type ZodType } from 'zod';
import type { Ack, ClientToServerEvents, JoinResult, ServerToClientEvents } from '../shared/contracts.js';
import { adjudicate, AdjudicationConflict } from './ai/adjudicator.js';
import { createHostFromEnv, HostError, readSecretEnv, type SemanticEvaluation } from './host.js';
import { rubricItemLabel } from './scoring.js';
import { SQLiteRoomRepository } from './sqlite-repository.js';
import { asPublicError, RoomService } from './room-service.js';
import { DomainError } from './types.js';

type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents>;
const commandId = z.string().min(1).max(80).optional();
const base = z.object({ commandId });
const nickname = z.string().min(1).max(40);
const accessCookieName = 'soup_access';

function cookies(req: Request | GameSocket['request']): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    try {
      result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // Ignore malformed cookies rather than treating them as authenticated.
    }
  }
  return result;
}

function sameHash(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function createApplication(options: { clientMode?: 'static' | 'vite' | 'none'; databasePath?: string } = {}) {
  const clientMode = options.clientMode ?? 'none';
  const repository = new SQLiteRoomRepository(options.databasePath ?? resolve(process.env.DATA_DIR ?? './data', 'soup-players.sqlite'));
  const host = createHostFromEnv();
  const scheduler = host.scheduler;
  const rooms = new RoomService(repository, undefined, host.mode, Number(process.env.ROOM_TTL_MS ?? 7 * 24 * 60 * 60 * 1000));
  const app = express();
  const httpServer = createServer(app);
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, { serveClient: false });
  const accessCode = readSecretEnv('ACCESS_CODE', 'ACCESS_CODE_FILE');
  const accessHash = accessCode ? createHash('sha256').update(accessCode).digest('hex') : null;
  const inflight = new Set<string>();
  const inflightReveals = new Map<string, Promise<Record<string, SemanticEvaluation> | undefined>>();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));
  app.use((_req, res, next) => {
    const scriptSource = clientMode === 'vite' ? "script-src 'self' 'unsafe-inline';" : "script-src 'self';";
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', `default-src 'self'; ${scriptSource} style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'`);
    next();
  });

  const accessAttempts = new Map<string, number[]>();
  app.get('/api/access', (req, res) => {
    res.json({ required: Boolean(accessHash), authorized: !accessHash || sameHash(cookies(req)[accessCookieName], accessHash) });
  });
  app.post('/api/access', (req, res) => {
    const ip = req.ip ?? 'unknown';
    const now = Date.now();
    const recent = (accessAttempts.get(ip) ?? []).filter((time) => now - time < 10 * 60_000);
    if (recent.length >= 8) {
      res.status(429).json({ ok: false, error: '访问尝试过多，请稍后再试' });
      return;
    }
    const parsed = z.object({ code: z.string().max(200) }).safeParse(req.body);
    const valid = !accessHash || (parsed.success && sameHash(createHash('sha256').update(parsed.data.code).digest('hex'), accessHash));
    if (!valid) {
      recent.push(now);
      accessAttempts.set(ip, recent);
      res.status(401).json({ ok: false, error: '访问口令不正确' });
      return;
    }
    if (accessHash) {
      const secure = process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== 'false';
      res.setHeader('Set-Cookie', `${accessCookieName}=${accessHash}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure ? '; Secure' : ''}`);
    }
    res.json({ ok: true });
  });
  app.get('/api/health', (_req, res) => {
    try {
      repository.db.prepare('SELECT 1').get();
      res.json({ ok: true, persistence: 'sqlite', hostMode: host.mode });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  io.use((socket, next) => {
    if (accessHash && !sameHash(cookies(socket.request)[accessCookieName], accessHash)) {
      next(new Error('ACCESS_REQUIRED'));
      return;
    }
    next();
  });

  async function broadcast(code: string): Promise<void> {
    const room = rooms.getRoom(code);
    if (!room) return;
    for (const player of room.players) {
      if (player.online && player.connectionId) io.to(player.connectionId).emit('room:snapshot', rooms.snapshot(room, player.id));
    }
  }

  function ackError(ack: (result: Ack<never>) => void, error: unknown): void {
    if (error instanceof ZodError) {
      ack({ ok: false, error: { code: 'INVALID_INPUT', message: '提交内容格式不正确' } });
      return;
    }
    ack({ ok: false, error: asPublicError(error) });
  }

  function register<T>(
    socket: GameSocket,
    event: keyof ClientToServerEvents,
    schema: ZodType<T>,
    handler: (payload: T) => Promise<void>,
    options?: { allowDissolvedLeave?: boolean },
  ): void {
    socket.on(event as never, (async (payload: unknown, ack: (result: Ack) => void) => {
      try {
        const playerId = socket.data.playerId as string | undefined;
        if (!playerId) throw new DomainError('NOT_IN_ROOM', '你还没有加入房间');
        if (!options?.allowDissolvedLeave) {
          rooms.assertConnectionOwner(playerId, socket.id);
        }
        await handler(schema.parse(payload));
        ack({ ok: true });
      } catch (error) {
        ackError(ack, error);
      }
    }) as never);
  }

  function sessionResult(socket: GameSocket, roomCode: string, playerId: string, token: string): JoinResult {
    const room = rooms.getRoom(roomCode);
    if (!room) throw new Error('Room missing after session creation');
    socket.data.playerId = playerId;
    socket.data.roomCode = roomCode;
    void socket.join(roomCode);
    return { roomCode, playerId, token, snapshot: rooms.snapshot(room, playerId) };
  }

  const STALE_WORK_CODES = new Set(['ROOM_NOT_FOUND', 'QUESTION_NOT_FOUND', 'GAME_ONLY', 'ROUND_CHANGED', 'STORY_UNAVAILABLE']);

  function scheduleAnswer(code: string, questionId: string, expectedRoundId: string | null): void {
    const key = `${code}:${expectedRoundId ?? ''}:${questionId}`;
    if (inflight.has(key)) return;
    inflight.add(key);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const work = rooms.hostWork(code, questionId, expectedRoundId);
          const understanding = await scheduler.understand(work);
          const room = rooms.getRoom(code);
          if (!room?.lockedStory || room.phase !== 'game' || (room.roundId ?? null) !== expectedRoundId) {
            throw new DomainError('ROUND_CHANGED', '当前轮次已变更');
          }
          const result = adjudicate(room.lockedStory, questionId, understanding, Object.values(room.decisions));
          await rooms.completeQuestion(code, questionId, result, expectedRoundId);
          await broadcast(code);
        } catch (error: unknown) {
          if (error instanceof DomainError && STALE_WORK_CODES.has(error.code)) {
            return;
          }
          let reason: 'AI_UNAVAILABLE' | 'AI_TIMEOUT' | 'AI_BUDGET_EXCEEDED' | 'AI_INVALID_OUTPUT' | 'ADJUDICATION_CONFLICT' = 'AI_UNAVAILABLE';
          let source: 'host' | 'adjudicator' | 'domain' | 'unexpected' = 'unexpected';
          if (error instanceof HostError) {
            reason = error.code;
            source = 'host';
          } else if (error instanceof AdjudicationConflict) {
            reason = 'ADJUDICATION_CONFLICT';
            source = 'adjudicator';
          } else if (error instanceof DomainError) {
            source = 'domain';
            const allowed = ['AI_TIMEOUT', 'AI_BUDGET_EXCEEDED', 'AI_INVALID_OUTPUT', 'ADJUDICATION_CONFLICT'] as const;
            if (allowed.includes(error.code as typeof allowed[number])) {
              reason = error.code as typeof allowed[number];
            }
          }
          console.warn(JSON.stringify({ level: 'warn', message: 'host question failed', code: reason, source }));
          await rooms.failQuestion(code, questionId, reason, expectedRoundId).catch(() => undefined);
          await broadcast(code);
        } finally {
          inflight.delete(key);
        }
      })();
    }, 60);
    timer.unref();
  }

  function scheduleChallenge(code: string, questionId: string, expectedRoundId: string | null): void {
    const key = `challenge:${code}:${expectedRoundId ?? ''}:${questionId}`;
    if (inflight.has(key)) return;
    inflight.add(key);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const work = rooms.hostWork(code, questionId, expectedRoundId);
          const understanding = await scheduler.understand({ ...work, reviewMode: true });
          const room = rooms.getRoom(code);
          if (!room?.lockedStory || room.phase !== 'game' || (room.roundId ?? null) !== expectedRoundId) {
            throw new DomainError('ROUND_CHANGED', '当前轮次已变更');
          }
          const history = Object.values(room.decisions).filter((decision) => decision.questionId !== questionId);
          const result = adjudicate(room.lockedStory, questionId, understanding, history, { reviewMode: true });
          await rooms.completeChallenge(code, questionId, result, expectedRoundId);
          await broadcast(code);
        } catch (error: unknown) {
          if (error instanceof DomainError && STALE_WORK_CODES.has(error.code)) {
            return;
          }
          const reason = error instanceof HostError ? error.code : error instanceof AdjudicationConflict ? 'ADJUDICATION_CONFLICT' : 'AI_UNAVAILABLE';
          console.warn(JSON.stringify({ level: 'warn', message: 'host challenge review failed', code: reason }));
          await rooms.completeChallenge(code, questionId, null, expectedRoundId).catch(() => undefined);
          await broadcast(code);
        } finally {
          inflight.delete(key);
        }
      })();
    }, 60);
    timer.unref();
  }

  function scheduleHint(code: string, level: 1 | 2 | 3, expectedRoundId: string | null): void {
    const key = `hint:${code}:${expectedRoundId ?? ''}:${level}`;
    if (inflight.has(key)) return;
    inflight.add(key);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const work = rooms.hintWork(code, expectedRoundId);
          let generated = null;
          try {
            generated = await scheduler.generateHint(work);
          } catch (error: unknown) {
            const reason = error instanceof HostError ? error.code : 'AI_UNAVAILABLE';
            console.warn(JSON.stringify({ level: 'warn', message: 'host hint generation fell back', code: reason }));
          }
          await rooms.completeHint(code, generated, expectedRoundId);
          await broadcast(code);
        } catch (error: unknown) {
          if (error instanceof DomainError && STALE_WORK_CODES.has(error.code)) {
            return;
          }
          console.warn(JSON.stringify({ level: 'warn', message: 'host hint completion failed' }));
          await rooms.completeHint(code, null, expectedRoundId).catch(() => undefined);
          await broadcast(code);
        } finally {
          inflight.delete(key);
        }
      })();
    }, 60);
    timer.unref();
  }

  async function evaluatePreparedReveal(
    prepared: ReturnType<RoomService['prepareRevealEvaluations']>,
  ): Promise<Record<string, SemanticEvaluation> | undefined> {
    if (prepared.submissions.length === 0) return undefined;
    const key = `reveal:${prepared.code}:${prepared.roundId ?? ''}:${prepared.submissionFingerprint}`;
    let evalPromise = inflightReveals.get(key);
    if (!evalPromise) {
      evalPromise = scheduler.evaluateSubmissions({
        story: {
          storyId: prepared.story.storyId,
          title: prepared.story.title,
          noodle: prepared.story.noodle,
          answer: prepared.story.answer,
        },
        rubric: prepared.story.rubric.map((item) => ({
          id: item.id,
          kind: item.kind,
          core: item.core,
          reverse: item.reverse,
          weight: item.weight,
          keys: [...item.keys],
          label: rubricItemLabel(prepared.story, item),
        })),
        submissions: prepared.submissions,
      }).then((result) => result ?? undefined).finally(() => inflightReveals.delete(key));
      inflightReveals.set(key, evalPromise);
    }
    return evalPromise;
  }

  function scheduleRevealVote(code: string, expectedRoundId: string | null): void {
    const key = `reveal-vote:${code}:${expectedRoundId ?? ''}`;
    if (inflight.has(key)) return;
    inflight.add(key);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const work = rooms.revealVoteWork(code, expectedRoundId);
          let evaluations: Record<string, SemanticEvaluation> | undefined;
          if (work.submissions.length > 0) {
            try {
              evaluations = await evaluatePreparedReveal(work);
            } catch (error) {
              const reason = error instanceof HostError ? error.code : 'AI_UNAVAILABLE';
              console.warn(JSON.stringify({ level: 'warn', message: 'semantic reveal vote evaluation failed, falling back to local scoring', code: reason }));
              evaluations = undefined;
            }
          }
          await rooms.completeRevealVote(code, evaluations, expectedRoundId);
          await broadcast(code);
        } catch (error: unknown) {
          if (error instanceof DomainError && (STALE_WORK_CODES.has(error.code) || error.code === 'NO_REVEAL_REQUEST')) {
            return;
          }
          console.warn(JSON.stringify({ level: 'warn', message: 'reveal vote completion failed' }));
          await rooms.completeRevealVote(code, undefined, expectedRoundId).catch(() => undefined);
          await broadcast(code);
        } finally {
          inflight.delete(key);
        }
      })();
    }, 60);
    timer.unref();
  }

  const limits = new Map<string, number[]>();
  function allow(socket: GameSocket, key: string, limit: number, windowMs = 10_000): void {
    const mapKey = `${socket.id}:${key}`;
    const now = Date.now();
    const recent = (limits.get(mapKey) ?? []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) throw new DomainError('RATE_LIMIT', '操作太频繁，请稍后再试');
    recent.push(now);
    limits.set(mapKey, recent);
  }

  io.on('connection', (socket) => {
    const recentCommands: number[] = [];
    socket.use((_event, next) => {
      const now = Date.now();
      while (recentCommands[0] && now - recentCommands[0] > 10_000) recentCommands.shift();
      if (recentCommands.length >= 80) {
        next(new Error('COMMAND_RATE_LIMIT'));
        return;
      }
      recentCommands.push(now);
      next();
    });

    socket.on('room:create', async (payload, ack) => {
      try {
        if (socket.data.playerId || socket.data.roomCode) {
          throw new DomainError('ALREADY_IN_ROOM', '当前连接已在房间中');
        }
        const input = z.object({ nickname, color: z.string().max(8).optional() }).parse(payload);
        const { room, player, token } = await rooms.create(input.nickname, socket.id, input.color as Parameters<RoomService['create']>[2]);
        const data = sessionResult(socket, room.code, player.id, token);
        ack({ ok: true, data });
        await broadcast(room.code);
      } catch (error) { ackError(ack, error); }
    });
    socket.on('room:join', async (payload, ack) => {
      try {
        if (socket.data.playerId || socket.data.roomCode) {
          throw new DomainError('ALREADY_IN_ROOM', '当前连接已在房间中');
        }
        const input = z.object({ code: z.string().length(6), nickname, color: z.string().max(8).optional() }).parse(payload);
        const { room, player, token } = await rooms.join(input.code, input.nickname, socket.id, input.color as Parameters<RoomService['join']>[3]);
        const data = sessionResult(socket, room.code, player.id, token);
        ack({ ok: true, data });
        await broadcast(room.code);
      } catch (error) { ackError(ack, error); }
    });
    socket.on('room:resume', async (payload, ack) => {
      try {
        const input = z.object({ code: z.string().length(6), token: z.string().min(20).max(100) }).parse(payload);
        const normalizedCode = input.code.trim().toUpperCase();
        if (socket.data.roomCode && socket.data.roomCode !== normalizedCode) {
          throw new DomainError('ALREADY_IN_ROOM', '当前连接已在房间中');
        }
        const { room, player, previousConnectionId } = await rooms.resume(input.code, input.token, socket.id);
        if (previousConnectionId && previousConnectionId !== socket.id) {
          const oldSocket = io.sockets.sockets.get(previousConnectionId);
          if (oldSocket) {
            oldSocket.data.playerId = undefined;
            oldSocket.data.roomCode = undefined;
            void oldSocket.leave(room.code);
          }
        }
        const data = sessionResult(socket, room.code, player.id, input.token);
        ack({ ok: true, data });
        await broadcast(room.code);
      } catch (error) { ackError(ack, error); }
    });

    register(socket, 'player:identity', base.extend({ nickname, color: z.string().max(4) }), async (payload) => {
      await rooms.updateIdentity(socket.data.playerId, payload.commandId, payload.nickname, payload.color as Parameters<RoomService['updateIdentity']>[3]);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'player:ready', base.extend({ ready: z.boolean() }), async (payload) => {
      await rooms.setReady(socket.data.playerId, payload.commandId, payload.ready);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'lobby:nominate', base.extend({ storyId: z.string().max(100).nullable() }), async (payload) => {
      await rooms.nominate(socket.data.playerId, payload.commandId, payload.storyId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'lobby:start-vote', base, async (payload) => {
      await rooms.startVote(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'lobby:back-nominate', base, async (payload) => {
      await rooms.backToNominate(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'lobby:vote', base.extend({ storyId: z.union([z.string().max(100), z.literal('abstain')]) }), async (payload) => {
      await rooms.vote(socket.data.playerId, payload.commandId, payload.storyId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'lobby:start-game', base.extend({ storyId: z.string().max(100).optional() }), async (payload) => {
      await rooms.startGame(socket.data.playerId, payload.commandId, payload.storyId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'chat:send', base.extend({ text: z.string().max(1200) }), async (payload) => {
      allow(socket, 'discussion', 30);
      await rooms.sendDiscussion(socket.data.playerId, payload.commandId, payload.text);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'question:ask', base.extend({ text: z.string().max(600) }), async (payload) => {
      allow(socket, 'question', 12);
      const roomCode = socket.data.roomCode as string;
      const result = await rooms.askQuestion(socket.data.playerId, payload.commandId, payload.text);
      await broadcast(roomCode);
      if (result.isNew) scheduleAnswer(roomCode, result.questionId, result.roundId);
    });
    register(socket, 'question:same', base.extend({ questionId: z.string().uuid() }), async (payload) => {
      await rooms.sameQuestion(socket.data.playerId, payload.commandId, payload.questionId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'question:retry', base.extend({ questionId: z.string().uuid() }), async (payload) => {
      const roomCode = socket.data.roomCode as string;
      const result = await rooms.retryQuestion(socket.data.playerId, payload.commandId, payload.questionId);
      await broadcast(roomCode);
      if (result.isNew) scheduleAnswer(roomCode, result.questionId, result.roundId);
    });
    register(socket, 'answer:challenge', base.extend({ questionId: z.string().uuid() }), async (payload) => {
      if (host.mode !== 'openai-compatible') {
        await rooms.challengeAnswer(socket.data.playerId, payload.commandId, payload.questionId);
        await broadcast(socket.data.roomCode);
        return;
      }
      const started = await rooms.beginChallenge(socket.data.playerId, payload.commandId, payload.questionId);
      await broadcast(started.code);
      if (started.isNew) scheduleChallenge(started.code, started.questionId, started.roundId);
    });
    const hintFocusSchema = z.enum(['auto', 'people', 'timeline', 'motive', 'anomaly']).optional();
    register(socket, 'hint:request', base.extend({ focus: hintFocusSchema }), async (payload) => {
      const deferDelivery = host.mode === 'openai-compatible';
      const outcome = await rooms.requestHint(socket.data.playerId, payload.commandId, {
        focus: payload.focus,
        deferDelivery,
      });
      await broadcast(outcome.code);
      if (outcome.approved && deferDelivery) {
        scheduleHint(outcome.code, outcome.level, outcome.roundId);
      }
    });
    register(socket, 'hint:confirm', base, async (payload) => {
      const deferDelivery = host.mode === 'openai-compatible';
      const outcome = await rooms.confirmHint(socket.data.playerId, payload.commandId, {
        deferDelivery,
      });
      await broadcast(outcome.code);
      if (outcome.approved && deferDelivery) {
        scheduleHint(outcome.code, outcome.level, outcome.roundId);
      }
    });
    register(socket, 'hint:reject', base, async (payload) => {
      await rooms.rejectHint(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'hint:cancel', base, async (payload) => {
      await rooms.cancelHint(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'reveal:request', base, async (payload) => {
      const deferReveal = host.mode === 'openai-compatible';
      const outcome = await rooms.requestReveal(socket.data.playerId, payload.commandId, {
        deferReveal,
      });
      await broadcast(outcome.code);
      if (outcome.approved && deferReveal) {
        scheduleRevealVote(outcome.code, outcome.roundId);
      }
    });
    register(socket, 'reveal:confirm', base, async (payload) => {
      const deferReveal = host.mode === 'openai-compatible';
      const outcome = await rooms.confirmReveal(socket.data.playerId, payload.commandId, {
        deferReveal,
      });
      await broadcast(outcome.code);
      if (outcome.approved && deferReveal) {
        scheduleRevealVote(outcome.code, outcome.roundId);
      }
    });
    register(socket, 'reveal:reject', base, async (payload) => {
      await rooms.rejectReveal(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'reveal:cancel', base, async (payload) => {
      await rooms.cancelReveal(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'clue:add', base.extend({
      title: z.string().max(140), category: z.string().max(10), kind: z.enum(['fact', 'hypothesis']), sourceQuestionId: z.string().uuid().optional(),
    }), async (payload) => {
      await rooms.addClue(socket.data.playerId, payload.commandId, payload as Parameters<RoomService['addClue']>[2]);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'clue:pin', base.extend({
      clueId: z.string().uuid(), pinned: z.boolean(),
    }), async (payload) => {
      await rooms.setCluePin(socket.data.playerId, payload.commandId, {
        clueId: payload.clueId,
        pinned: payload.pinned,
      });
      await broadcast(socket.data.roomCode);
    });
    const draft = z.object({ event: z.string().max(4200), people: z.string().max(1200), motive: z.string().max(1200), twist: z.string().max(2200) });
    register(socket, 'submission:save', base.extend({ draft }), async (payload) => {
      await rooms.saveDraft(socket.data.playerId, payload.commandId, payload.draft);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'submission:lock', base.extend({ draft }), async (payload) => {
      await rooms.lockSubmission(socket.data.playerId, payload.commandId, payload.draft);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'submission:skip', base, async (payload) => {
      await rooms.skipSubmission(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'result:reveal', base, async (payload) => {
      const callerPlayerId = socket.data.playerId as string;
      const callerSocketId = socket.id;
      let targetRoomCode = socket.data.roomCode as string;
      let evaluations: Record<string, SemanticEvaluation> | undefined;
      let revealGuard: { connectionId: string; expectedRoundId?: string | null; expectedSubmissionFingerprint?: string } = {
        connectionId: callerSocketId,
      };
      if (host.mode === 'openai-compatible' && !rooms.hasCommandResult(callerPlayerId, payload.commandId)) {
        const prepared = rooms.prepareRevealEvaluations(callerPlayerId, callerSocketId);
        targetRoomCode = prepared.code;
        revealGuard = {
          connectionId: callerSocketId,
          expectedRoundId: prepared.roundId,
          expectedSubmissionFingerprint: prepared.submissionFingerprint,
        };
        if (prepared.submissions.length > 0) {
          try {
            evaluations = await evaluatePreparedReveal(prepared);
          } catch (error) {
            const code = error instanceof HostError ? error.code : 'AI_UNAVAILABLE';
            console.warn(JSON.stringify({ level: 'warn', message: 'semantic reveal evaluation failed, falling back to local scoring', code }));
            evaluations = undefined;
          }
        }
      }
      await rooms.reveal(callerPlayerId, payload.commandId, evaluations, revealGuard);
      await broadcast(targetRoomCode);
    });
    register(socket, 'result:advance', base, async (payload) => {
      await rooms.advanceResult(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'room:again', base, async (payload) => {
      await rooms.again(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'room:dissolve', base, async (payload) => {
      await rooms.dissolve(socket.data.playerId, payload.commandId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'room:kick-offline', base.extend({ playerId: z.string().uuid() }), async (payload) => {
      await rooms.removeOfflinePlayer(socket.data.playerId, payload.commandId, payload.playerId);
      await broadcast(socket.data.roomCode);
    });
    register(socket, 'room:leave', base, async (payload) => {
      const { code } = await rooms.leave(socket.data.playerId, payload.commandId, socket.id);
      socket.data.playerId = undefined;
      socket.data.roomCode = undefined;
      await socket.leave(code);
      await broadcast(code);
    }, { allowDissolvedLeave: true });

    socket.on('disconnect', () => {
      const playerId = socket.data.playerId as string | undefined;
      const code = socket.data.roomCode as string | undefined;
      limits.delete(`${socket.id}:question`);
      limits.delete(`${socket.id}:discussion`);
      if (!playerId || !code) return;
      void rooms.disconnect(playerId, socket.id).then(() => broadcast(code)).catch(() => undefined);
    });
  });

  app.use((req, res, next) => {
    let decodedPath = req.path;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).end();
      return;
    }
    if (/(^|\/)(\.env(\.|$)|\.git(\/|$)|\.?secrets?(\/|$)|data(\/|$)|backups(\/|$))/i.test(decodedPath)) {
      res.status(404).end();
      return;
    }
    next();
  });

  let closeVite: (() => Promise<void>) | undefined;
  const currentDir = dirname(fileURLToPath(import.meta.url));
  if (clientMode === 'static') {
    const clientDir = resolve(currentDir, '../../client');
    app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path.startsWith('/socket.io/')) return next();
      res.sendFile(resolve(clientDir, 'index.html'));
    });
  } else if (clientMode === 'vite') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
    closeVite = () => vite.close();
  }

  for (const room of repository.list()) {
    for (const event of room.timeline) {
      if (event.type === 'question' && event.status === 'pending') scheduleAnswer(room.code, event.questionId, room.roundId ?? null);
    }
  }
  const cleanup = setInterval(() => rooms.cleanupExpired(), 60 * 60_000);
  cleanup.unref();

  return {
    app, httpServer, io, rooms, repository, host, scheduler,
    async close() {
      clearInterval(cleanup);
      scheduler.close();
      await closeVite?.();
      await new Promise<void>((done) => io.close(() => done()));
      repository.close();
    },
  };
}

export type Application = Awaited<ReturnType<typeof createApplication>>;
