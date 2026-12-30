import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  EMPTY_DRAFT,
  HINT_FOCUS_OPTIONS,
  HINT_LEVEL_META,
  PLAYER_COLORS,
  normalizeClueTitle,
  normalizeFactClueKey,
  type ClueCategory,
  type ClueView,
  type ColorId,
  type FinalDraft,
  type HintFocus,
  type HostMode,
  type PlayerView,
  type ResultRow,
  type RoomSnapshot,
  type SubmissionView,
  type TimelineEvent,
} from '../shared/contracts.js';
import { ANSWER_TEXT, adjudicate, type DecisionRecord } from './ai/adjudicator.js';
import { buildHintRequest, buildUnderstandRequest, pickSmartFallbackHint } from './ai/context.js';
import { publicStory, STORIES, type StoryDefinition } from './content.js';
import type { GeneratedHint, HostAnswer, SemanticEvaluation } from './host.js';
import {
  analyzeRoundProcess,
  buildFallbackRoundSummary,
  buildRoundAwards,
  computeFinalScore,
  precisionForAttempts,
  rankRows,
  rubricItemLabel,
  scoreFromItemStatuses,
  scoreFromMatchedIds,
  scoreSubmission,
} from './scoring.js';
import {
  assertDomain,
  DomainError,
  type PlayerInternal,
  type RoomInternal,
  type RoomRepository,
} from './types.js';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const MAX_PLAYERS = 8;
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function cleanText(value: string, maxLength: number, label: string, required = true): string {
  assertDomain(typeof value === 'string', 'INVALID_INPUT', `${label}格式不正确`);
  const text = value.trim();
  if (required) assertDomain(text.length > 0, 'INVALID_INPUT', `请填写${label}`);
  assertDomain(text.length <= maxLength, 'INPUT_TOO_LONG', `${label}不能超过 ${maxLength} 个字符`);
  return text;
}

function cleanDraft(draft: FinalDraft): FinalDraft {
  return {
    event: cleanText(draft.event, 4000, '实际经过', false),
    people: cleanText(draft.people, 1000, '人物关系', false),
    motive: cleanText(draft.motive, 1000, '核心动机', false),
    twist: cleanText(draft.twist, 2000, '手法与反转', false),
  };
}

function normalizeQuestion(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function newCode(): string {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

function colorHue(hex: string): number {
  const [r, g, b] = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)]
    .map((part) => Number.parseInt(part, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return 0;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return (hue * 60 + 360) % 360;
}

const PLAYER_COLOR_HUES = new Map(PLAYER_COLORS.map((color) => [color.id, colorHue(color.value)]));
function hueDistance(first: ColorId, second: ColorId): number {
  const distance = Math.abs((PLAYER_COLOR_HUES.get(first) ?? 0) - (PLAYER_COLOR_HUES.get(second) ?? 0)) % 360;
  return Math.min(distance, 360 - distance);
}

function chooseSpacedColor(occupied: Set<ColorId>) {
  let best: (typeof PLAYER_COLORS)[number] | undefined;
  let bestDistance = -1;
  for (const candidate of PLAYER_COLORS) {
    if (occupied.has(candidate.id)) continue;
    if (occupied.size === 0) return candidate;
    const nearestDistance = Math.min(...Array.from(occupied, (color) => hueDistance(candidate.id, color)));
    if (nearestDistance > bestDistance) {
      best = candidate;
      bestDistance = nearestDistance;
    }
  }
  return best;
}

function playerView(player: PlayerInternal): PlayerView {
  const { tokenHash: _tokenHash, connectionId: _connectionId, ...view } = player;
  return view;
}

type QuestionEvent = Extract<TimelineEvent, { type: 'question' }>;
type AnswerEvent = Extract<TimelineEvent, { type: 'answer' }>;

export class RoomService {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly playerRooms = new Map<string, string>();
  private readonly liveRooms = new Map<string, RoomInternal>();
  private readonly pendingConnections = new Set<string>();

  constructor(
    private readonly repository: RoomRepository,
    private readonly chooseIndex: (max: number) => number = randomInt,
    private readonly hostMode: HostMode = 'demo',
    private readonly ttlMs = DEFAULT_TTL,
  ) {
    for (const room of repository.list()) {
      if (room.revealRequest?.status === 'revealing') {
        room.revealRequest = null;
      }
      this.liveRooms.set(room.code, room);
      for (const player of room.players) {
        player.online = false;
        player.connectionId = undefined;
        this.playerRooms.set(player.id, room.code);
      }
    }
  }

  private async enqueue<T>(code: string, operation: () => T | Promise<T>): Promise<T> {
    const previous = this.queues.get(code) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.queues.set(code, current);
    try {
      return await current;
    } finally {
      if (this.queues.get(code) === current) this.queues.delete(code);
    }
  }

  private refreshExpiry(room: RoomInternal): void {
    room.updatedAt = Date.now();
    room.expiresAt = room.updatedAt + this.ttlMs;
  }

  private base(room: RoomInternal): { id: string; seq: number; at: number } {
    room.seq += 1;
    this.refreshExpiry(room);
    return { id: randomUUID(), seq: room.seq, at: Date.now() };
  }

  private touch(room: RoomInternal): void {
    room.seq += 1;
    this.refreshExpiry(room);
  }

  private system(room: RoomInternal, text: string): void {
    room.timeline.push({ ...this.base(room), type: 'system', text });
  }

  private requireRoom(code: string): RoomInternal {
    const normalized = code.trim().toUpperCase();
    let room = this.liveRooms.get(normalized);
    if (!room) {
      room = this.repository.get(normalized);
      if (room) {
        if (room.hintRequest?.status === 'generating') {
          room.hintRequest = null;
        }
        if (room.revealRequest?.status === 'revealing') {
          room.revealRequest = null;
        }
        this.liveRooms.set(normalized, room);
      }
    }
    assertDomain(room, 'ROOM_NOT_FOUND', '房间不存在或邀请码已失效');
    return room;
  }

  getRoom(code: string): RoomInternal | undefined {
    try {
      return this.requireRoom(code);
    } catch {
      return undefined;
    }
  }

  private roomForPlayer(playerId: string): RoomInternal {
    const code = this.playerRooms.get(playerId);
    assertDomain(code, 'NOT_IN_ROOM', '你还没有加入房间');
    return this.requireRoom(code);
  }

  private requirePlayer(room: RoomInternal, playerId: string): PlayerInternal {
    const player = room.players.find((item) => item.id === playerId);
    assertDomain(player, 'NOT_A_MEMBER', '你不是这个房间的玩家');
    return player;
  }

  private requireHost(room: RoomInternal, playerId: string): PlayerInternal {
    const player = this.requirePlayer(room, playerId);
    assertDomain(player.isHost, 'HOST_ONLY', '只有房主可以执行这个操作');
    return player;
  }

  private assertCanReveal(room: RoomInternal, playerId: string): PlayerInternal {
    const player = this.requirePlayer(room, playerId);
    const hostOnline = room.players.some((item) => item.isHost && item.online);
    if (hostOnline) {
      assertDomain(player.isHost, 'HOST_ONLY', '只有房主可以执行这个操作');
    } else {
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能揭晓结果');
    }
    return player;
  }

  hasCommandResult(playerId: string, commandId: string | undefined): boolean {
    if (!commandId) return false;
    const room = this.roomForPlayer(playerId);
    return room.commandResults.has(`${playerId}:${commandId}`);
  }

  private onlinePlayers(room: RoomInternal): PlayerInternal[] {
    return room.players.filter((player) => player.online);
  }

  private findOnlineByConnection(connectionId: string): { room: RoomInternal; player: PlayerInternal } | undefined {
    if (!connectionId) return undefined;
    for (const room of this.liveRooms.values()) {
      const player = room.players.find((item) => item.online && item.connectionId === connectionId);
      if (player) return { room, player };
    }
    return undefined;
  }

  private assertConnectionAvailable(connectionId: string): void {
    assertDomain(!this.pendingConnections.has(connectionId), 'ALREADY_IN_ROOM', '当前连接正在加入房间，请稍后重试');
    assertDomain(!this.findOnlineByConnection(connectionId), 'ALREADY_IN_ROOM', '当前连接已在房间中');
  }

  assertConnectionOwner(playerId: string, connectionId: string): void {
    const room = this.roomForPlayer(playerId);
    const player = this.requirePlayer(room, playerId);
    assertDomain(
      player.online && player.connectionId === connectionId,
      'SESSION_SUPERSEDED',
      '当前连接已失效，请刷新页面',
    );
  }

  private question(room: RoomInternal, questionId: string): QuestionEvent {
    const question = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.questionId === questionId);
    assertDomain(question, 'QUESTION_NOT_FOUND', '没有找到这条问题');
    return question;
  }

  private async mutate<T>(
    playerId: string,
    commandId: string | undefined,
    operation: (room: RoomInternal, player: PlayerInternal) => T,
  ): Promise<T> {
    const room = this.roomForPlayer(playerId);
    return this.enqueue(room.code, () => {
      const dedupKey = commandId ? `${playerId}:${commandId}` : null;
      if (dedupKey && room.commandResults.has(dedupKey)) return room.commandResults.get(dedupKey) as T;
      const player = this.requirePlayer(room, playerId);
      const result = operation(room, player);
      if (dedupKey) room.commandResults.set(dedupKey, result);
      try {
        this.repository.save(room);
      } catch (error) {
        if (dedupKey) room.commandResults.delete(dedupKey);
        const persisted = this.repository.get(room.code);
        if (persisted && persisted !== room) Object.assign(room, persisted);
        throw error;
      }
      return result;
    });
  }

  async create(nicknameInput: string, connectionId: string, preferredColor?: ColorId): Promise<{ room: RoomInternal; player: PlayerInternal; token: string }> {
    const nickname = cleanText(nicknameInput, 20, '昵称');
    this.assertConnectionAvailable(connectionId);
    let code = newCode();
    while (this.repository.get(code)) code = newCode();
    const token = randomBytes(24).toString('base64url');
    const color = PLAYER_COLORS.some((item) => item.id === preferredColor) ? (preferredColor as ColorId) : 'c1';
    const player: PlayerInternal = {
      id: randomUUID(), nickname, color, seat: 1, isHost: true, ready: true, online: true,
      joinedAt: Date.now(), tokenHash: hashToken(token), connectionId,
    };
    const now = Date.now();
    const room: RoomInternal = {
      code, phase: 'lobby', lobbyStage: 'nominate', players: [player], candidates: [], votes: {},
      lockedStory: null, roundId: null, timeline: [], clues: [], submissions: {}, result: null, roomScores: {}, playedStoryIds: [], seq: 1,
      questionSequence: 0, commandResults: new Map(), decisions: {}, guideStates: {}, validAnswerCount: 0,
      hintRequest: null, revealRequest: null, updatedAt: now, expiresAt: now + this.ttlMs,
    };
    this.repository.save(room);
    this.liveRooms.set(code, room);
    this.playerRooms.set(player.id, code);
    return { room, player, token };
  }

  async join(code: string, nicknameInput: string, connectionId: string, preferredColor?: ColorId): Promise<{ room: RoomInternal; player: PlayerInternal; token: string }> {
    const nickname = cleanText(nicknameInput, 20, '昵称');
    this.assertConnectionAvailable(connectionId);
    const room = this.requireRoom(code);
    this.pendingConnections.add(connectionId);
    try {
      return await this.enqueue(room.code, () => {
        assertDomain(!this.findOnlineByConnection(connectionId), 'ALREADY_IN_ROOM', '当前连接已在房间中');
        assertDomain(room.phase !== 'dissolved', 'ROOM_DISSOLVED', '房间已经解散');
        assertDomain(
          !(room.phase === 'game' && room.revealRequest?.status === 'revealing'),
          'REVEAL_IN_PROGRESS',
          '正在评分并揭晓真相，请稍候再加入',
        );
        const staleOffline = room.phase === 'lobby'
          ? room.players.filter((item) => !item.online && !item.isHost && item.nickname === nickname)
          : [];
        const staleIds = new Set(staleOffline.map((item) => item.id));
        const activePlayers = staleIds.size > 0
          ? room.players.filter((item) => !staleIds.has(item.id))
          : room.players;
        assertDomain(activePlayers.length < MAX_PLAYERS, 'ROOM_FULL', '房间的 8 个席位已经坐满');
        const occupiedSeats = new Set(activePlayers.map((player) => player.seat));
        const seat = Array.from({ length: MAX_PLAYERS }, (_, index) => index + 1).find((value) => !occupiedSeats.has(value));
        const occupiedColors = new Set(activePlayers.map((player) => player.color));
        const preferred = PLAYER_COLORS.find((item) => item.id === preferredColor && !occupiedColors.has(item.id));
        const color = preferred ?? chooseSpacedColor(occupiedColors);
        assertDomain(seat && color, 'ROOM_FULL', '没有可用的席位或玩家颜色');
        const token = randomBytes(24).toString('base64url');
        const player: PlayerInternal = {
          id: randomUUID(), nickname, color: color.id, seat, isHost: false, ready: true, online: true,
          joinedAt: Date.now(), tokenHash: hashToken(token), connectionId,
        };
        const prevPlayers = [...room.players];
        const prevCandidates = room.candidates.map((candidate) => ({ ...candidate, nominatorIds: [...candidate.nominatorIds] }));
        const prevVotes = { ...room.votes };
        const prevRoomScores = { ...room.roomScores };
        const prevTimelineLength = room.timeline.length;
        const prevSeq = room.seq;
        const prevUpdatedAt = room.updatedAt;
        const prevExpiresAt = room.expiresAt;
        if (staleIds.size > 0) {
          room.players = activePlayers;
          room.candidates.forEach((candidate) => {
            candidate.nominatorIds = candidate.nominatorIds.filter((id) => !staleIds.has(id));
          });
          room.candidates = room.candidates.filter((candidate) => candidate.nominatorIds.length > 0);
          for (const staleId of staleIds) {
            delete room.votes[staleId];
            delete room.roomScores[staleId];
          }
        }
        const shouldInitSubmission = room.phase === 'game';
        if (shouldInitSubmission) {
          room.submissions[player.id] = { status: 'draft', draft: { ...EMPTY_DRAFT }, submitCount: 0 };
        }
        room.players.push(player);
        this.playerRooms.set(player.id, room.code);
        this.system(room, `${player.nickname} 加入了会话。`);
        try {
          this.repository.save(room);
        } catch (error) {
          room.players = prevPlayers;
          room.candidates = prevCandidates;
          room.votes = prevVotes;
          room.roomScores = prevRoomScores;
          if (shouldInitSubmission) delete room.submissions[player.id];
          this.playerRooms.delete(player.id);
          room.timeline.length = prevTimelineLength;
          room.seq = prevSeq;
          room.updatedAt = prevUpdatedAt;
          room.expiresAt = prevExpiresAt;
          throw error;
        }
        for (const staleId of staleIds) this.playerRooms.delete(staleId);
        return { room, player, token };
      });
    } finally {
      this.pendingConnections.delete(connectionId);
    }
  }

  async resume(code: string, token: string, connectionId: string): Promise<{ room: RoomInternal; player: PlayerInternal; previousConnectionId?: string }> {
    const room = this.requireRoom(code);
    assertDomain(!this.pendingConnections.has(connectionId), 'ALREADY_IN_ROOM', '当前连接正在加入房间，请稍后重试');
    this.pendingConnections.add(connectionId);
    try {
      return await this.enqueue(room.code, () => {
        const hashed = hashToken(token);
        const player = room.players.find((item) => item.tokenHash === hashed);
        assertDomain(player, 'INVALID_SESSION', '重连身份已失效，请重新加入房间');
        assertDomain(room.phase !== 'dissolved', 'ROOM_DISSOLVED', '房间已经解散');
        const existing = this.findOnlineByConnection(connectionId);
        if (existing && (existing.room.code !== room.code || existing.player.id !== player.id)) {
          throw new DomainError('ALREADY_IN_ROOM', '当前连接已在房间中');
        }
        if (player.online && player.connectionId === connectionId) {
          return { room, player };
        }
        const prevOnline = player.online;
        const prevConnectionId = player.connectionId;
        const prevReady = player.ready;
        const prevSeq = room.seq;
        const prevUpdatedAt = room.updatedAt;
        const prevExpiresAt = room.expiresAt;
        const prevHadPlayerRoom = this.playerRooms.has(player.id);
        const prevPlayerRoom = this.playerRooms.get(player.id);
        player.online = true;
        player.connectionId = connectionId;
        if (room.phase === 'lobby') player.ready = true;
        this.playerRooms.set(player.id, room.code);
        this.touch(room);
        try {
          this.repository.save(room);
        } catch (error) {
          player.online = prevOnline;
          player.connectionId = prevConnectionId;
          player.ready = prevReady;
          room.seq = prevSeq;
          room.updatedAt = prevUpdatedAt;
          room.expiresAt = prevExpiresAt;
          if (prevHadPlayerRoom && prevPlayerRoom !== undefined) {
            this.playerRooms.set(player.id, prevPlayerRoom);
          } else {
            this.playerRooms.delete(player.id);
          }
          throw error;
        }
        return {
          room,
          player,
          ...(prevConnectionId && prevConnectionId !== connectionId ? { previousConnectionId: prevConnectionId } : {}),
        };
      });
    } finally {
      this.pendingConnections.delete(connectionId);
    }
  }

  async disconnect(playerId: string, connectionId: string): Promise<string | null> {
    const room = this.roomForPlayer(playerId);
    await this.enqueue(room.code, () => {
      const player = this.requirePlayer(room, playerId);
      if (player.connectionId !== connectionId || !player.online) return;
      player.online = false;
      player.connectionId = undefined;
      this.touch(room);
      this.repository.save(room);
    });
    return room.code;
  }

  async leave(playerId: string, _commandId?: string, connectionId?: string): Promise<{ code: string; deleted: boolean }> {
    const room = this.roomForPlayer(playerId);
    return this.enqueue(room.code, () => {
      const player = this.requirePlayer(room, playerId);
      if (connectionId) {
        const superseded = room.phase === 'dissolved'
          ? Boolean(player.connectionId && player.connectionId !== connectionId)
          : !player.online || player.connectionId !== connectionId;
        assertDomain(!superseded, 'SESSION_SUPERSEDED', '当前连接已失效，请刷新页面');
      }
      const code = room.code;
      if (room.phase !== 'lobby') {
        player.online = false;
        player.connectionId = undefined;
        if (room.phase === 'game' || room.phase === 'result') {
          let nextHost: PlayerInternal | undefined;
          if (player.isHost) {
            nextHost = this.onlinePlayers(room).sort((a, b) => a.joinedAt - b.joinedAt)[0];
            if (nextHost) {
              player.isHost = false;
              nextHost.isHost = true;
            }
          }
          this.system(room, `${player.nickname} 暂时离开了会话${nextHost ? `，${nextHost.nickname} 已接任房主` : ''}。`);
        } else {
          this.touch(room);
        }
        this.repository.save(room);
        return { code, deleted: false };
      }
      room.players = room.players.filter((item) => item.id !== playerId);
      this.playerRooms.delete(playerId);
      room.candidates.forEach((candidate) => {
        candidate.nominatorIds = candidate.nominatorIds.filter((id) => id !== playerId);
      });
      room.candidates = room.candidates.filter((candidate) => candidate.nominatorIds.length > 0);
      delete room.votes[playerId];
      if (!room.players.length) {
        this.liveRooms.delete(code);
        this.repository.delete(code);
        return { code, deleted: true };
      }
      if (player.isHost) {
        const nextHost = this.onlinePlayers(room).sort((a, b) => a.joinedAt - b.joinedAt)[0] ?? room.players[0];
        if (nextHost) nextHost.isHost = true;
      }
      this.system(room, `${player.nickname} 离开了会话。`);
      this.repository.save(room);
      return { code, deleted: false };
    });
  }

  async removeOfflinePlayer(actorId: string, commandId: string | undefined, targetPlayerId: string): Promise<void> {
    await this.mutate(actorId, commandId, (room) => {
      assertDomain(room.phase === 'lobby', 'LOBBY_ONLY', '只能在选题等待阶段移除离线成员');
      this.requireHost(room, actorId);
      const target = room.players.find((item) => item.id === targetPlayerId);
      assertDomain(target, 'PLAYER_NOT_FOUND', '该成员已不在房间中');
      assertDomain(target.id !== actorId, 'CANNOT_REMOVE_SELF', '不能移除自己');
      assertDomain(!target.online, 'PLAYER_ONLINE', '只能移除已离线的成员');
      room.players = room.players.filter((item) => item.id !== targetPlayerId);
      room.candidates.forEach((candidate) => {
        candidate.nominatorIds = candidate.nominatorIds.filter((id) => id !== targetPlayerId);
      });
      room.candidates = room.candidates.filter((candidate) => candidate.nominatorIds.length > 0);
      delete room.votes[targetPlayerId];
      delete room.roomScores[targetPlayerId];
      this.system(room, `已移除离线成员 ${target.nickname}。`);
    });
    this.playerRooms.delete(targetPlayerId);
  }

  updateIdentity(playerId: string, commandId: string | undefined, nicknameInput: string, color: ColorId): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'lobby', 'LOBBY_ONLY', '只能等待房间修改昵称和颜色');
      const nickname = cleanText(nicknameInput, 20, '昵称');
      assertDomain(PLAYER_COLORS.some((item) => item.id === color), 'INVALID_COLOR', '请选择有效的玩家颜色');
      assertDomain(!room.players.some((item) => item.id !== playerId && item.color === color), 'COLOR_TAKEN', '这个颜色已经被其他玩家使用');
      player.nickname = nickname;
      player.color = color;
      this.touch(room);
    });
  }

  setReady(playerId: string, commandId: string | undefined, ready: boolean): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'lobby', 'LOBBY_ONLY', '当前不在等待房间');
      player.ready = ready;
      this.touch(room);
    });
  }

  nominate(playerId: string, commandId: string | undefined, storyId: string | null): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'lobby' && room.lobbyStage === 'nominate', 'NOMINATE_CLOSED', '当前不能修改提名');
      room.candidates.forEach((candidate) => {
        candidate.nominatorIds = candidate.nominatorIds.filter((id) => id !== playerId);
      });
      if (storyId) {
        assertDomain(STORIES.some((story) => story.storyId === storyId), 'STORY_NOT_FOUND', '这道题不在公开题库中');
        const candidate = room.candidates.find((item) => item.storyId === storyId);
        if (candidate) candidate.nominatorIds.push(playerId);
        else room.candidates.push({ storyId, nominatorIds: [playerId] });
      }
      room.candidates = room.candidates.filter((candidate) => candidate.nominatorIds.length > 0);
      this.touch(room);
    });
  }

  startVote(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      assertDomain(room.phase === 'lobby' && room.lobbyStage === 'nominate', 'INVALID_PHASE', '当前不能开始投票');
      assertDomain(this.onlinePlayers(room).length >= 2, 'NOT_ENOUGH_PLAYERS', '至少需要 2 名在线玩家才能开始');
      room.lobbyStage = 'vote';
      room.votes = {};
      this.system(room, '已发起话题投票。');
    });
  }

  backToNominate(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      assertDomain(room.phase === 'lobby' && room.lobbyStage === 'vote', 'INVALID_PHASE', '当前不在投票阶段');
      room.lobbyStage = 'nominate';
      room.votes = {};
      this.touch(room);
    });
  }

  vote(playerId: string, commandId: string | undefined, storyId: string | 'abstain'): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'lobby' && room.lobbyStage === 'vote', 'VOTE_CLOSED', '当前不能投票');
      if (storyId !== 'abstain') assertDomain(room.candidates.some((candidate) => candidate.storyId === storyId), 'NOT_A_CANDIDATE', '只能给已提名的候选题投票');
      room.votes[playerId] = storyId;
      this.touch(room);
    });
  }

  startGame(playerId: string, commandId?: string, storyId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      assertDomain(room.phase === 'lobby', 'INVALID_PHASE', '当前不在等待阶段');
      assertDomain(this.onlinePlayers(room).length >= 2, 'NOT_ENOUGH_PLAYERS', '至少需要 2 名在线玩家才能开始');
      assertDomain(!(room.lobbyStage === 'vote' && storyId !== undefined), 'INVALID_PHASE', '投票阶段不能直接指定题目，请先返回选题');
      let selected: StoryDefinition;
      if (storyId !== undefined) {
        const found = STORIES.find((story) => story.storyId === storyId);
        assertDomain(found, 'STORY_NOT_FOUND', '这道题不在公开题库中');
        selected = found;
      } else if (room.lobbyStage === 'vote' && room.candidates.length > 0) {
        const counts = room.candidates.map((candidate) => ({
          storyId: candidate.storyId,
          count: Object.values(room.votes).filter((vote) => vote === candidate.storyId).length,
        }));
        const highest = Math.max(...counts.map((item) => item.count));
        const top = counts.filter((item) => item.count === highest);
        const chosen = top[this.chooseIndex(top.length)];
        selected = STORIES.find((story) => story.storyId === chosen?.storyId) as StoryDefinition;
      } else {
        selected = STORIES[this.chooseIndex(STORIES.length)] as StoryDefinition;
      }
      assertDomain(selected, 'STORY_UNAVAILABLE', '当前没有可用题目');
      room.lockedStory = selected;
      room.roundId = randomUUID();
      room.phase = 'game';
      room.timeline = [];
      room.clues = [];
      room.result = null;
      room.questionSequence = 0;
      room.decisions = {};
      room.guideStates = Object.fromEntries(selected.milestones.map((milestone) => [milestone.milestoneId, { milestoneId: milestone.milestoneId, autoPushed: false, lastAutoAnswerCount: 0 }]));
      room.validAnswerCount = 0;
      room.hintRequest = null;
      room.revealRequest = null;
      room.submissions = Object.fromEntries(room.players.map((player) => [player.id, { status: 'draft', draft: { ...EMPTY_DRAFT }, submitCount: 0 }]));
      this.touch(room);
    });
  }

  sendDiscussion(playerId: string, commandId: string | undefined, textInput: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '对局开始后才可以发送讨论');
      const text = cleanText(textInput, 1000, '讨论内容');
      room.timeline.push({ ...this.base(room), type: 'discussion', actorId: playerId, text });
    });
  }

  askQuestion(playerId: string, commandId: string | undefined, textInput: string): Promise<{ questionId: string; isNew: boolean; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '对局开始后才可以提问');
      const text = cleanText(textInput, 500, '问题');
      const pendingCount = room.timeline.filter((event) => event.type === 'question' && event.status === 'pending').length;
      assertDomain(pendingCount < 20, 'HOST_QUEUE_FULL', '主持人繁忙，请稍后再提问');
      const normalized = normalizeQuestion(text);
      const duplicate = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.status === 'pending' && normalizeQuestion(event.text) === normalized);
      if (duplicate) {
        if (!duplicate.askerIds.includes(playerId)) duplicate.askerIds.push(playerId);
        this.touch(room);
        return { questionId: duplicate.questionId, isNew: false, roundId: room.roundId ?? null };
      }
      room.questionSequence += 1;
      const questionId = randomUUID();
      room.timeline.push({ ...this.base(room), type: 'question', actorId: playerId, questionId, number: room.questionSequence, text, askerIds: [playerId], status: 'pending' });
      return { questionId, isNew: true, roundId: room.roundId ?? null };
    });
  }

  sameQuestion(playerId: string, commandId: string | undefined, questionId: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      const question = this.question(room, questionId);
      if (!question.askerIds.includes(playerId)) question.askerIds.push(playerId);
      this.touch(room);
    });
  }

  retryQuestion(playerId: string, commandId: string | undefined, questionId: string): Promise<{ questionId: string; isNew: boolean; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room) => {
      const question = this.question(room, questionId);
      assertDomain(question.status === 'failed', 'NOT_RETRYABLE', '这条问题当前不需要重试');
      question.status = 'pending';
      this.touch(room);
      return { questionId, isNew: true, roundId: room.roundId ?? null };
    });
  }

  hostWork(code: string, questionId: string, expectedRoundId?: string | null) {
    const room = this.requireRoom(code);
    assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不在对局阶段');
    if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) {
      throw new DomainError('ROUND_CHANGED', '当前轮次已变更');
    }
    return buildUnderstandRequest(room, questionId);
  }

  private recomputeValidAnswerCount(room: RoomInternal): number {
    let count = 0;
    for (const event of room.timeline) {
      if (event.type !== 'answer') continue;
      const decision = room.decisions[event.questionId];
      const effectiveType = decision?.answerType ?? event.answerType;
      const hasCoveredFact = Boolean(decision?.factId || (decision?.coveredFactIds?.length ?? 0) > 0);
      if (['yes', 'no', 'both'].includes(effectiveType) && hasCoveredFact) {
        count += 1;
      }
    }
    return count;
  }

  private computeSubmissionFingerprint(room: RoomInternal): string {
    return room.players
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((player) => {
        const sub = room.submissions[player.id];
        const status = sub?.status ?? 'draft';
        const count = sub?.submitCount ?? 0;
        const draft = status === 'locked' && sub ? sub.draft : EMPTY_DRAFT;
        return `${player.id}:${status}:${count}:${JSON.stringify(draft)}`;
      })
      .join('|');
  }

  completeQuestion(
    code: string,
    questionId: string,
    input: HostAnswer | { answer: HostAnswer; decision: DecisionRecord },
    expectedRoundId?: string | null,
  ): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game') return;
      if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) return;
      const question = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.questionId === questionId);
      if (!question || question.status !== 'pending') return;
      const answer = 'answer' in input ? input.answer : input;
      const decision = 'decision' in input ? input.decision : null;
      question.status = 'answered';
      if (decision) room.decisions[questionId] = decision;
      room.timeline.push({ ...this.base(room), type: 'answer', questionId, number: question.number, answerType: answer.type, text: answer.text });
      room.validAnswerCount = this.recomputeValidAnswerCount(room);
      this.repository.save(room);
    });
  }

  failQuestion(
    code: string,
    questionId: string,
    reason: 'AI_UNAVAILABLE' | 'AI_TIMEOUT' | 'AI_BUDGET_EXCEEDED' | 'AI_INVALID_OUTPUT' | 'ADJUDICATION_CONFLICT',
    expectedRoundId?: string | null,
  ): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game') return;
      if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) return;
      const question = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.questionId === questionId);
      if (!question || question.status !== 'pending') return;
      question.status = 'failed';
      const message = reason === 'AI_BUDGET_EXCEEDED' ? '主持人请求预算已用完，此问题保留，可稍后重试。' : '主持人暂时无法回答，此问题保留，可重试。';
      this.system(room, `#Q${question.number} ${message}`);
      this.repository.save(room);
    });
  }

  private hintRequiredVotes(room: RoomInternal): number {
    const onlineCount = this.onlinePlayers(room).length;
    if (onlineCount <= 1) return 1;
    if (onlineCount <= 3) return 2;
    return Math.ceil(onlineCount / 2);
  }

  private normalizeHintRequest(request: NonNullable<RoomInternal['hintRequest']>) {
    const confirmed = Array.from(new Set([request.requesterId, ...request.confirmedIds]));
    const rejected = Array.from(new Set((request.rejectedIds ?? []).filter((id) => !confirmed.includes(id))));
    const focus: HintFocus = request.focus ?? 'auto';
    const status = request.status ?? 'voting';
    return {
      ...request,
      confirmedIds: confirmed,
      rejectedIds: rejected,
      focus,
      status,
    };
  }

  private appendHintEvent(room: RoomInternal, level: 1 | 2 | 3, focus: HintFocus, generated: GeneratedHint): void {
    room.timeline.push({
      ...this.base(room),
      type: 'hint',
      level,
      text: generated.text,
      trigger: 'manual',
      focus,
      ...(generated.focusLabel ? { focusLabel: generated.focusLabel } : {}),
      ...(generated.refQuestionId ? { refQuestionId: generated.refQuestionId } : {}),
      ...(typeof generated.refQuestionNumber === 'number' ? { refQuestionNumber: generated.refQuestionNumber } : {}),
      source: generated.source,
    });
  }

  requestHint(
    playerId: string,
    commandId?: string,
    options?: { focus?: HintFocus; deferDelivery?: boolean },
  ): Promise<{ code: string; approved: boolean; level: 1 | 2 | 3; focus: HintFocus; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能请求提示');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能发起提示');
      assertDomain(!room.hintRequest, 'HINT_REQUEST_EXISTS', '已有一条待确认提示请求');
      const used = room.timeline.filter((event) => event.type === 'hint').length;
      assertDomain(used < 3, 'HINTS_EXHAUSTED', '三级提示都已使用');
      const level = (used + 1) as 1 | 2 | 3;
      const focus: HintFocus = options?.focus ?? 'auto';
      const requiredVotes = this.hintRequiredVotes(room);
      const levelMeta = HINT_LEVEL_META[level];
      const focusLabel = focus !== 'auto'
        ? HINT_FOCUS_OPTIONS.find((item) => item.id === focus)?.label
        : undefined;

      if (requiredVotes <= 1) {
        if (options?.deferDelivery) {
          room.hintRequest = {
            level,
            requesterId: playerId,
            confirmedIds: [playerId],
            rejectedIds: [],
            focus,
            status: 'generating',
          };
          this.touch(room);
        } else {
          const fallback = pickSmartFallbackHint(room, level, focus);
          this.appendHintEvent(room, level, focus, fallback);
          room.hintRequest = null;
        }
        return { code: room.code, approved: true, level, focus, roundId: room.roundId ?? null };
      }

      room.hintRequest = {
        level,
        requesterId: playerId,
        confirmedIds: [playerId],
        rejectedIds: [],
        focus,
        status: 'voting',
      };
      this.system(
        room,
        `已发起 L${level} · ${levelMeta.name}${focusLabel ? `（${focusLabel}）` : ''} 提示投票（需 ${requiredVotes} 人同意，每用 1 次提示全员精准分 -5）。`,
      );
      return { code: room.code, approved: false, level, focus, roundId: room.roundId ?? null };
    });
  }

  confirmHint(
    playerId: string,
    commandId?: string,
    options?: { deferDelivery?: boolean },
  ): Promise<{ code: string; approved: boolean; level: 1 | 2 | 3; focus: HintFocus; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory && room.hintRequest, 'NO_HINT_REQUEST', '当前没有待确认提示请求');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能确认提示');
      const request = this.normalizeHintRequest(room.hintRequest);
      assertDomain(request.status !== 'generating', 'HINT_GENERATING', '主理人正在生成提示，请稍候');
      assertDomain(request.requesterId !== playerId, 'OTHER_PLAYER_REQUIRED', '需要另一位在线玩家确认');
      assertDomain(!request.confirmedIds.includes(playerId), 'ALREADY_CONFIRMED', '你已同意本次提示请求');

      const confirmedIds = [...request.confirmedIds, playerId];
      const rejectedIds = request.rejectedIds.filter((id) => id !== playerId);
      const onlineIds = new Set(this.onlinePlayers(room).map((member) => member.id));
      const onlineConfirmed = confirmedIds.filter((id) => onlineIds.has(id)).length;
      const requiredVotes = this.hintRequiredVotes(room);

      if (onlineConfirmed >= requiredVotes) {
        if (options?.deferDelivery) {
          room.hintRequest = {
            ...request,
            confirmedIds,
            rejectedIds,
            status: 'generating',
          };
          this.touch(room);
        } else {
          const fallback = pickSmartFallbackHint(room, request.level, request.focus);
          this.appendHintEvent(room, request.level, request.focus, fallback);
          room.hintRequest = null;
        }
        return { code: room.code, approved: true, level: request.level, focus: request.focus, roundId: room.roundId ?? null };
      }

      room.hintRequest = {
        ...request,
        confirmedIds,
        rejectedIds,
        status: 'voting',
      };
      this.touch(room);
      return { code: room.code, approved: false, level: request.level, focus: request.focus, roundId: room.roundId ?? null };
    });
  }

  rejectHint(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory && room.hintRequest, 'NO_HINT_REQUEST', '当前没有待确认提示请求');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能表态');
      const request = this.normalizeHintRequest(room.hintRequest);
      assertDomain(request.status !== 'generating', 'HINT_GENERATING', '主理人正在生成提示，请稍候');
      assertDomain(request.requesterId !== playerId, 'REQUESTER_USE_CANCEL', '发起人可直接取消提示请求');
      assertDomain(!request.rejectedIds.includes(playerId), 'ALREADY_REJECTED', '你已反对本次提示请求');

      const confirmedIds = request.confirmedIds.filter((id) => id !== playerId);
      const rejectedIds = [...request.rejectedIds, playerId];
      const onlineIds = new Set(this.onlinePlayers(room).map((member) => member.id));
      const onlineCount = onlineIds.size;
      const onlineRejected = rejectedIds.filter((id) => onlineIds.has(id)).length;
      const requiredVotes = this.hintRequiredVotes(room);

      if (onlineCount - onlineRejected < requiredVotes) {
        room.hintRequest = null;
        this.system(room, `L${request.level} 提示未获过半同意，已取消。`);
        return;
      }

      room.hintRequest = {
        ...request,
        confirmedIds,
        rejectedIds,
        status: 'voting',
      };
      this.touch(room);
    });
  }

  cancelHint(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.hintRequest, 'NO_HINT_REQUEST', '当前没有待确认提示请求');
      const request = this.normalizeHintRequest(room.hintRequest);
      assertDomain(request.status !== 'generating', 'HINT_GENERATING', '主理人正在生成提示，请稍候');
      assertDomain(request.requesterId === playerId || player.isHost, 'NOT_ALLOWED', '只有发起人或房主可以取消');
      room.hintRequest = null;
      this.touch(room);
    });
  }

  hintWork(code: string, expectedRoundId?: string | null) {
    const room = this.requireRoom(code);
    assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不在对局阶段');
    if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) {
      throw new DomainError('ROUND_CHANGED', '当前轮次已变更');
    }
    assertDomain(room.hintRequest && room.hintRequest.status === 'generating', 'NO_HINT_REQUEST', '当前没有待生成的提示');
    return buildHintRequest(room, room.hintRequest.level, room.hintRequest.focus ?? 'auto');
  }

  completeHint(code: string, generated: GeneratedHint | null, expectedRoundId?: string | null): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game' || !room.lockedStory) return;
      if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) return;
      if (!room.hintRequest || room.hintRequest.status !== 'generating') return;
      const request = this.normalizeHintRequest(room.hintRequest);
      const finalHint = generated ?? pickSmartFallbackHint(room, request.level, request.focus);
      this.appendHintEvent(room, request.level, request.focus, finalHint);
      room.hintRequest = null;
      this.repository.save(room);
    });
  }

  async beginChallenge(playerId: string, commandId: string | undefined, questionId: string): Promise<{ code: string; questionId: string; isNew: boolean; roundId: string | null }> {
    let created = false;
    const result = await this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能标记回答');
      const answer = room.timeline.find((event): event is AnswerEvent => event.type === 'answer' && event.questionId === questionId);
      const original = room.decisions[questionId];
      assertDomain(answer && original, 'ANSWER_NOT_FOUND', '这条回答没有可复核的裁决记录');
      room.timeline.push({ ...this.base(room), type: 'challenge', questionId, actorId: playerId });
      created = true;
      return { code: room.code, questionId, roundId: room.roundId ?? null };
    });
    return { ...result, isNew: created };
  }

  completeChallenge(
    code: string,
    questionId: string,
    reviewResult: { answer: HostAnswer; decision: DecisionRecord } | null,
    expectedRoundId?: string | null,
  ): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game') return;
      if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) return;
      const answer = room.timeline.find((event): event is AnswerEvent => event.type === 'answer' && event.questionId === questionId);
      const original = room.decisions[questionId];
      if (!answer || !original) return;
      if (!reviewResult) {
        room.timeline.push({
          ...this.base(room), type: 'correction', questionId, status: 'pending',
          text: '当前无法完成复核，已标记待复核，原回答不变。',
        });
        this.repository.save(room);
        return;
      }
      room.decisions[questionId] = reviewResult.decision;
      room.validAnswerCount = this.recomputeValidAnswerCount(room);
      const isAdvancing = ['yes', 'no', 'both'].includes(reviewResult.decision.answerType);
      if (reviewResult.decision.answerType === original.answerType) {
        room.timeline.push({
          ...this.base(room), type: 'correction', questionId, status: 'confirmed',
          text: '复核完成，原回答不变。',
        });
      } else {
        room.timeline.push({
          ...this.base(room), type: 'correction', questionId, status: 'corrected',
          text: `复核修正：#Q${answer.number} 更正为「${reviewResult.answer.text}」`,
          newAnswerType: reviewResult.decision.answerType,
          newText: reviewResult.answer.text,
        });
        if (isAdvancing) {
          for (const clue of room.clues) {
            if (clue.kind !== 'fact' || clue.sourceQuestionId !== questionId) continue;
            clue.title = this.syncFactClueTitle(clue.title, answer.number, reviewResult.answer.text, true);
          }
        } else {
          room.clues = room.clues.filter((clue) => !(clue.kind === 'fact' && clue.sourceQuestionId === questionId));
        }
      }
      this.repository.save(room);
    });
  }

  challengeAnswer(playerId: string, commandId: string | undefined, questionId: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能标记回答');
      const answer = room.timeline.find((event): event is AnswerEvent => event.type === 'answer' && event.questionId === questionId);
      const original = room.decisions[questionId];
      assertDomain(answer && original, 'ANSWER_NOT_FOUND', '这条回答没有可复核的裁决记录');
      room.timeline.push({ ...this.base(room), type: 'challenge', questionId, actorId: playerId });
      let status: 'confirmed' | 'pending' = 'pending';
      try {
        const history = Object.values(room.decisions).filter((decision) => decision.questionId !== questionId);
        const review = adjudicate(room.lockedStory as StoryDefinition, questionId, original.understanding, history);
        if (review.decision.answerType === original.answerType && review.decision.factId === original.factId) status = 'confirmed';
      } catch {
        status = 'pending';
      }
      room.timeline.push({
        ...this.base(room), type: 'correction', questionId, status,
        text: status === 'confirmed' ? '复核完成，原回答不变。' : '当前无法消解争议，已标记待复核，原回答不变。',
      });
    });
  }

  private syncFactClueTitle(title: string, questionNumber: number, effectiveText: string, forceSuffix: boolean): string {
    const suffix = ` → ${effectiveText}`;
    const formatWithSuffix = (rawBase: string): string => {
      const base = rawBase.trim() || `#Q${questionNumber}`;
      const maxBase = Math.max(1, 120 - suffix.length);
      const clippedBase = base.length <= maxBase ? base : `${base.slice(0, Math.max(1, maxBase - 1))}…`;
      return `${clippedBase}${suffix}`;
    };
    const arrowIdx = title.lastIndexOf(' → ');
    if (arrowIdx > 0) {
      return formatWithSuffix(title.slice(0, arrowIdx));
    }
    if (!forceSuffix) return title;
    const dotIdx = title.lastIndexOf(' · ');
    if (dotIdx > 0) {
      return formatWithSuffix(title.slice(0, dotIdx));
    }
    const answerTexts = Object.values(ANSWER_TEXT).slice().sort((a, b) => b.length - a.length);
    const trimmed = title.trim();
    for (const candidate of answerTexts) {
      if (trimmed.endsWith(candidate)) {
        const prefix = trimmed.slice(0, trimmed.length - candidate.length).replace(/[\s·→:：-]+$/, '');
        return formatWithSuffix(prefix);
      }
    }
    return formatWithSuffix(trimmed);
  }

  addClue(playerId: string, commandId: string | undefined, input: { title: string; category: ClueCategory; kind: 'fact' | 'hypothesis'; sourceQuestionId?: string }): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '对局开始后才可以整理线索');
      let title = cleanText(input.title, 120, '线索标题');
      const categories: ClueCategory[] = ['人物', '时间', '地点', '动机', '手法', '其他'];
      assertDomain(categories.includes(input.category), 'INVALID_CATEGORY', '请选择有效的线索分类');
      let duplicate: ClueView | undefined;
      if (input.kind === 'fact') {
        assertDomain(input.sourceQuestionId, 'SOURCE_REQUIRED', '已确认线索必须关联一条公开回答');
        const answer = room.timeline.find((event): event is AnswerEvent => event.type === 'answer' && event.questionId === input.sourceQuestionId);
        assertDomain(answer, 'ANSWER_NOT_FOUND', '没有找到来源回答');
        const effectiveType = room.decisions[input.sourceQuestionId]?.answerType ?? answer.answerType;
        assertDomain(['yes', 'no', 'both'].includes(effectiveType), 'INVALID_FACT_SOURCE', '这条回答不能整理为已确认事实');
        duplicate = room.clues.find((clue) => clue.kind === 'fact' && clue.sourceQuestionId === input.sourceQuestionId);
        if (!duplicate) {
          const effectiveText = ANSWER_TEXT[effectiveType];
          const wasCorrected = effectiveType !== answer.answerType;
          title = this.syncFactClueTitle(title, answer.number, effectiveText, wasCorrected);
          const factKey = normalizeFactClueKey(title);
          if (factKey) {
            duplicate = room.clues.find((clue) => clue.kind === 'fact' && normalizeFactClueKey(clue.title) === factKey);
          }
        }
      } else {
        const hypothesisKey = normalizeClueTitle(title);
        if (hypothesisKey) {
          duplicate = room.clues.find((clue) => clue.kind === 'hypothesis' && normalizeClueTitle(clue.title) === hypothesisKey);
        }
      }
      if (duplicate) {
        const pinnedBy = duplicate.pinnedBy ?? [];
        if (!pinnedBy.includes(playerId)) {
          duplicate.pinnedBy = [...pinnedBy, playerId];
          this.touch(room);
        }
        return;
      }
      const clue: ClueView = {
        id: randomUUID(),
        kind: input.kind,
        category: input.category,
        title,
        sourceQuestionId: input.sourceQuestionId,
        creatorId: playerId,
        pinnedBy: [playerId],
      };
      room.clues.push(clue);
      this.touch(room);
    });
  }

  setCluePin(playerId: string, commandId: string | undefined, input: { clueId: string; pinned: boolean }): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '对局开始后才可以固定线索');
      const clue = room.clues.find((item) => item.id === input.clueId);
      assertDomain(clue, 'CLUE_NOT_FOUND', '没有找到这条线索');
      const current = clue.pinnedBy ?? [];
      const exists = current.includes(playerId);
      if (input.pinned && !exists) {
        clue.pinnedBy = [...current, playerId];
        this.touch(room);
      } else if (!input.pinned && exists) {
        clue.pinnedBy = current.filter((id) => id !== playerId);
        this.touch(room);
      }
    });
  }

  saveDraft(playerId: string, commandId: string | undefined, draftInput: FinalDraft): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '当前不能保存最终还原');
      assertDomain(room.revealRequest?.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，无法修改答案');
      const submission = room.submissions[playerId];
      assertDomain(submission && submission.status !== 'locked' && submission.status !== 'skip', 'SUBMISSION_LOCKED', '你的提交已经锁定');
      submission.draft = cleanDraft(draftInput);
      submission.status = 'draft';
      this.touch(room);
    });
  }

  lockSubmission(playerId: string, commandId: string | undefined, draftInput: FinalDraft): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '当前不能提交最终还原');
      assertDomain(room.revealRequest?.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，无法修改答案');
      const submission = room.submissions[playerId];
      assertDomain(submission, 'SUBMISSION_NOT_FOUND', '提交状态不存在');
      const draft = cleanDraft(draftInput);
      assertDomain(
        [draft.event, draft.people, draft.motive, draft.twist].some(Boolean),
        'DRAFT_INCOMPLETE',
        '请先填写你的推理答案',
      );
      submission.draft = draft;
      submission.status = 'locked';
      submission.submitCount = (submission.submitCount ?? 0) + 1;
      submission.hintsUsedAtSubmit = room.timeline.filter((event) => event.type === 'hint').length;
      submission.questionsAtSubmit = room.timeline.filter((event) => event.type === 'answer').length;
      const nickname = this.requirePlayer(room, playerId).nickname;
      this.system(
        room,
        submission.submitCount === 1
          ? `${nickname} 已提交答案。`
          : `${nickname} 重新提交了答案（第 ${submission.submitCount} 次）。`,
      );
    });
  }

  skipSubmission(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '当前不能选择不提交');
      assertDomain(room.revealRequest?.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，无法修改答案');
      const submission = room.submissions[playerId];
      assertDomain(submission && submission.status !== 'locked', 'SUBMISSION_LOCKED', '你的提交已经锁定');
      submission.status = 'skip';
      submission.draft = { ...EMPTY_DRAFT };
      this.touch(room);
    });
  }

  private revealRequiredCount(room: RoomInternal): number {
    const onlineCount = this.onlinePlayers(room).length;
    if (onlineCount <= 0) return 0;
    return Math.floor(onlineCount / 2) + 1;
  }

  private canHostRevealRoom(room: RoomInternal): boolean {
    const online = this.onlinePlayers(room);
    if (online.length <= 0) return false;
    const lockedCount = online.filter((player) => room.submissions[player.id]?.status === 'locked').length;
    const required = Math.floor(online.length / 2) + 1;
    if (lockedCount >= required) return true;
    return online.every((player) => ['locked', 'skip'].includes(room.submissions[player.id]?.status ?? 'draft'));
  }

  private normalizeRevealRequest(request: NonNullable<RoomInternal['revealRequest']>) {
    const confirmed = Array.from(new Set([request.requesterId, ...request.confirmedIds]));
    const rejected = Array.from(new Set((request.rejectedIds ?? []).filter((id) => !confirmed.includes(id))));
    const status = request.status ?? 'voting';
    return {
      ...request,
      confirmedIds: confirmed,
      rejectedIds: rejected,
      status,
    };
  }

  private collectRevealEvaluationWork(room: RoomInternal): {
    code: string;
    roundId: string | null;
    submissionFingerprint: string;
    story: StoryDefinition;
    submissions: Array<{ playerId: string; draft: FinalDraft }>;
  } {
    const story = room.lockedStory as StoryDefinition;
    const submissions = room.players
      .filter((player) => room.submissions[player.id]?.status === 'locked')
      .map((player) => ({
        playerId: player.id,
        draft: { ...(room.submissions[player.id]!.draft) },
      }));
    return {
      code: room.code,
      roundId: room.roundId ?? null,
      submissionFingerprint: this.computeSubmissionFingerprint(room),
      story,
      submissions,
    };
  }

  requestReveal(
    playerId: string,
    commandId?: string,
    options?: { deferReveal?: boolean },
  ): Promise<{ code: string; approved: boolean; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能发起揭晓投票');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能发起揭晓投票');
      if (room.revealRequest) {
        if (room.revealRequest.status === 'revealing') {
          throw new DomainError('REVEAL_IN_PROGRESS', '正在评分并揭晓真相，请稍候');
        }
        throw new DomainError('REVEAL_REQUEST_EXISTS', '已有一条进行中的揭晓投票');
      }
      const requiredVotes = this.revealRequiredCount(room);
      assertDomain(requiredVotes > 0, 'NO_ONLINE_PLAYERS', '当前没有在线成员');

      if (requiredVotes <= 1) {
        if (options?.deferReveal) {
          room.revealRequest = {
            requesterId: playerId,
            confirmedIds: [playerId],
            rejectedIds: [],
            status: 'revealing',
          };
          this.touch(room);
        } else {
          this.finalizeReveal(room, undefined);
        }
        return { code: room.code, approved: true, roundId: room.roundId ?? null };
      }

      room.revealRequest = {
        requesterId: playerId,
        confirmedIds: [playerId],
        rejectedIds: [],
        status: 'voting',
      };
      this.system(room, `${player.nickname} 发起了揭晓真相投票（需 ${requiredVotes} 名在线成员同意，未提交成员记为缺交）。`);
      return { code: room.code, approved: false, roundId: room.roundId ?? null };
    });
  }

  confirmReveal(
    playerId: string,
    commandId?: string,
    options?: { deferReveal?: boolean },
  ): Promise<{ code: string; approved: boolean; roundId: string | null }> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory && room.revealRequest, 'NO_REVEAL_REQUEST', '当前没有进行中的揭晓投票');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能参与揭晓投票');
      const request = this.normalizeRevealRequest(room.revealRequest);
      assertDomain(request.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，请稍候');
      assertDomain(request.requesterId !== playerId, 'OTHER_PLAYER_REQUIRED', '需要其他在线成员同意');
      assertDomain(!request.confirmedIds.includes(playerId), 'ALREADY_CONFIRMED', '你已同意揭晓真相');

      const confirmedIds = [...request.confirmedIds, playerId];
      const rejectedIds = request.rejectedIds.filter((id) => id !== playerId);
      const onlineIds = new Set(this.onlinePlayers(room).map((member) => member.id));
      const onlineConfirmed = confirmedIds.filter((id) => onlineIds.has(id)).length;
      const requiredVotes = this.revealRequiredCount(room);
      assertDomain(requiredVotes > 0, 'NO_ONLINE_PLAYERS', '当前没有在线成员');

      if (onlineConfirmed >= requiredVotes) {
        if (options?.deferReveal) {
          room.revealRequest = {
            ...request,
            confirmedIds,
            rejectedIds,
            status: 'revealing',
          };
          this.touch(room);
        } else {
          this.finalizeReveal(room, undefined);
        }
        return { code: room.code, approved: true, roundId: room.roundId ?? null };
      }

      room.revealRequest = {
        ...request,
        confirmedIds,
        rejectedIds,
        status: 'voting',
      };
      this.touch(room);
      return { code: room.code, approved: false, roundId: room.roundId ?? null };
    });
  }

  rejectReveal(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.lockedStory && room.revealRequest, 'NO_REVEAL_REQUEST', '当前没有进行中的揭晓投票');
      assertDomain(player.online, 'PLAYER_OFFLINE', '离线玩家不能参与揭晓投票');
      const request = this.normalizeRevealRequest(room.revealRequest);
      assertDomain(request.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，请稍候');
      assertDomain(request.requesterId !== playerId, 'REQUESTER_USE_CANCEL', '发起人可直接取消揭晓投票');
      assertDomain(!request.rejectedIds.includes(playerId), 'ALREADY_REJECTED', '你已反对揭晓真相');

      const confirmedIds = request.confirmedIds.filter((id) => id !== playerId);
      const rejectedIds = [...request.rejectedIds, playerId];
      const onlineIds = new Set(this.onlinePlayers(room).map((member) => member.id));
      const onlineCount = onlineIds.size;
      const onlineRejected = rejectedIds.filter((id) => onlineIds.has(id)).length;
      const requiredVotes = this.revealRequiredCount(room);

      if (onlineCount - onlineRejected < requiredVotes) {
        room.revealRequest = null;
        this.system(room, '揭晓投票未获过半同意，已取消。');
        return;
      }

      room.revealRequest = {
        ...request,
        confirmedIds,
        rejectedIds,
        status: 'voting',
      };
      this.touch(room);
    });
  }

  cancelReveal(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.phase === 'game' && room.revealRequest, 'NO_REVEAL_REQUEST', '当前没有进行中的揭晓投票');
      const request = this.normalizeRevealRequest(room.revealRequest);
      assertDomain(request.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，无法取消');
      assertDomain(request.requesterId === playerId || player.isHost, 'NOT_ALLOWED', '只有发起人或房主可以取消');
      room.revealRequest = null;
      this.system(room, `${player.nickname} 取消了揭晓投票。`);
    });
  }

  revealVoteWork(code: string, expectedRoundId?: string | null): {
    code: string;
    roundId: string | null;
    submissionFingerprint: string;
    story: StoryDefinition;
    submissions: Array<{ playerId: string; draft: FinalDraft }>;
  } {
    const room = this.requireRoom(code);
    assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不在对局阶段');
    if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) {
      throw new DomainError('ROUND_CHANGED', '当前轮次已变更');
    }
    assertDomain(room.revealRequest && room.revealRequest.status === 'revealing', 'NO_REVEAL_REQUEST', '当前没有待结算的揭晓投票');
    return this.collectRevealEvaluationWork(room);
  }

  completeRevealVote(
    code: string,
    semanticEvaluations?: Record<string, SemanticEvaluation>,
    expectedRoundId?: string | null,
  ): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game' || !room.lockedStory) return;
      if (expectedRoundId !== undefined && (room.roundId ?? null) !== expectedRoundId) return;
      if (!room.revealRequest || room.revealRequest.status !== 'revealing') return;
      this.finalizeReveal(room, semanticEvaluations);
      this.repository.save(room);
    });
  }

  prepareRevealEvaluations(playerId: string, connectionId?: string): {
    code: string;
    roundId: string | null;
    submissionFingerprint: string;
    story: StoryDefinition;
    submissions: Array<{ playerId: string; draft: FinalDraft }>;
  } {
    if (connectionId) this.assertConnectionOwner(playerId, connectionId);
    const room = this.roomForPlayer(playerId);
    this.assertCanReveal(room, playerId);
    assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能揭晓结果');
    assertDomain(room.revealRequest?.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，请稍候');
    assertDomain(
      this.canHostRevealRoom(room),
      'SUBMISSIONS_PENDING',
      '已提交答案人数未超过半数，且仍有在线玩家未完成提交或跳过',
    );
    return this.collectRevealEvaluationWork(room);
  }

  private finalizeReveal(
    room: RoomInternal,
    semanticEvaluations?: Record<string, SemanticEvaluation>,
  ): void {
    for (const player of room.players) {
      const submission = room.submissions[player.id];
      if (submission && !['locked', 'skip'].includes(submission.status)) submission.status = 'missing';
    }
    const story = room.lockedStory as StoryDefinition;
    const allowedRubricIds = new Set(story.rubric.map((item) => item.id));
    const hintCount = room.timeline.filter((event) => event.type === 'hint').length;
    const { contributions, keyMoments, totalQuestions } = analyzeRoundProcess(room);

    const lockedPlayers = room.players.filter((player) => room.submissions[player.id]?.status === 'locked');
    const maxQuestionsAtSubmit = lockedPlayers.reduce(
      (max, player) => Math.max(max, room.submissions[player.id]?.questionsAtSubmit ?? 0),
      0,
    );

    const rows: ResultRow[] = room.players.slice().sort((a, b) => a.seat - b.seat).map((player) => {
      const submission = room.submissions[player.id];
      assertDomain(submission, 'SUBMISSION_NOT_FOUND', '提交状态不完整');
      const contribution = contributions[player.id];
      if (submission.status === 'locked') {
        const semantic = semanticEvaluations?.[player.id];
        const hasItemStatuses = Boolean(semantic?.itemStatuses && Object.keys(semantic.itemStatuses).length > 0);
        const hasValidSemantic = Boolean(semantic && (hasItemStatuses || Array.isArray(semantic.matchedIds)));
        const base = hasItemStatuses
          ? scoreFromItemStatuses(
            story,
            Object.fromEntries(
              Object.entries(semantic!.itemStatuses!).filter(([id]) => allowedRubricIds.has(id)),
            ),
          )
          : hasValidSemantic
            ? scoreFromMatchedIds(
              story,
              semantic!.matchedIds.filter((id) => allowedRubricIds.has(id)),
            )
            : scoreSubmission(story, submission.draft);
        const feedback = typeof semantic?.feedback === 'string' && semantic.feedback.trim()
          ? semantic.feedback.trim().slice(0, 80)
          : undefined;
        const contradictionPenalty = semantic?.contradictionPenalty && semantic.contradictionPenalty > 0
          ? semantic.contradictionPenalty
          : 0;
        const contradictionNote = contradictionPenalty > 0 && semantic?.contradictionNote?.trim()
          ? semantic.contradictionNote.trim().slice(0, 60)
          : undefined;
        const contentScore = base.score;
        const submitCount = Math.max(1, submission.submitCount ?? 1);
        const hintsUsedAtSubmit = typeof submission.hintsUsedAtSubmit === 'number'
          ? submission.hintsUsedAtSubmit
          : hintCount;
        const questionsAtSubmit = submission.questionsAtSubmit;
        const precisionScore = precisionForAttempts(submitCount, hintsUsedAtSubmit);
        const earlyBonus = (
          lockedPlayers.length >= 2
          && submitCount === 1
          && contradictionPenalty === 0
          && base.reverse >= 0.5
          && typeof questionsAtSubmit === 'number'
          && maxQuestionsAtSubmit - questionsAtSubmit >= 3
        )
          ? 4
          : 0;
        const finalScore = computeFinalScore({
          contentScore,
          contradictionPenalty,
          precisionScore,
          earlyBonus,
        });
        return {
          playerId: player.id,
          status: submission.status,
          draft: { ...submission.draft },
          score: finalScore,
          contentScore,
          ...(contradictionPenalty > 0 ? { contradictionPenalty } : {}),
          ...(contradictionNote ? { contradictionNote } : {}),
          ...(earlyBonus > 0 ? { earlyBonus } : {}),
          precisionScore,
          submitCount,
          hintsUsedAtSubmit,
          ...(typeof questionsAtSubmit === 'number' ? { questionsAtSubmit } : {}),
          coreCausal: base.coreCausal,
          reverse: base.reverse,
          eligible: finalScore > 0,
          ...(feedback ? { feedback } : {}),
          ...(contribution ? { contribution } : {}),
          items: base.items.map((item) => ({
            id: item.id,
            kind: item.kind,
            core: item.core,
            reverse: item.reverse,
            weight: item.weight,
            matched: item.matched,
            matchStatus: item.matchStatus,
            earnedWeight: item.earnedWeight,
            label: item.label,
          })),
        };
      }
      return {
        playerId: player.id,
        status: submission.status,
        draft: null,
        score: 0,
        contentScore: 0,
        precisionScore: 0,
        submitCount: 0,
        coreCausal: 0,
        reverse: 0,
        eligible: false,
        ...(contribution ? { contribution } : {}),
        items: story.rubric.map((item) => ({
          id: item.id,
          kind: item.kind,
          core: item.core,
          reverse: item.reverse,
          weight: item.weight,
          matched: false,
          matchStatus: 'miss' as const,
          earnedWeight: 0,
          label: rubricItemLabel(story, item),
        })),
      };
    });
    const sortedRows = rankRows(rows);
    const ranked = sortedRows.filter((row) => row.eligible);
    const best = ranked[0];
    const winnerIds = best
      ? ranked
        .filter((row) => (
          row.score === best.score
          && row.coreCausal === best.coreCausal
          && row.reverse === best.reverse
          && (row.submitCount ?? 1) === (best.submitCount ?? 1)
          && (row.questionsAtSubmit ?? Number.MAX_SAFE_INTEGER) === (best.questionsAtSubmit ?? Number.MAX_SAFE_INTEGER)
        ))
        .map((row) => row.playerId)
      : [];
    for (const winnerId of winnerIds) room.roomScores[winnerId] = (room.roomScores[winnerId] ?? 0) + 1;
    const publicPlayers = room.players.map(playerView);
    const awards = buildRoundAwards({
      rows: sortedRows,
      winnerIds,
      contributions,
      players: publicPlayers,
    });
    const roundSummary = buildFallbackRoundSummary({
      rows: sortedRows,
      winnerIds,
      totalQuestions,
      hintCount,
      players: publicPlayers,
    });
    room.result = {
      stage: 'scores',
      intro: story.intro,
      answer: story.answer,
      path: story.path,
      rows: sortedRows,
      winnerIds,
      rubricVersion: story.rubricVersion,
      hintCount,
      totalQuestions,
      roundSummary,
      awards,
      keyMoments,
    };
    room.revealRequest = null;
    room.hintRequest = null;
    room.phase = 'result';
    this.touch(room);
  }

  reveal(
    playerId: string,
    commandId?: string,
    semanticEvaluations?: Record<string, SemanticEvaluation>,
    options?: {
      connectionId?: string;
      expectedRoundId?: string | null;
      expectedSubmissionFingerprint?: string;
    },
  ): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      if (options?.connectionId) this.assertConnectionOwner(playerId, options.connectionId);
      this.assertCanReveal(room, playerId);
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能揭晓结果');
      assertDomain(room.revealRequest?.status !== 'revealing', 'REVEAL_IN_PROGRESS', '正在评分并揭晓真相，请稍候');
      if (options?.expectedRoundId !== undefined && (room.roundId ?? null) !== options.expectedRoundId) {
        throw new DomainError('ROUND_CHANGED', '当前轮次已变更，请刷新');
      }
      if (
        options?.expectedSubmissionFingerprint !== undefined
        && this.computeSubmissionFingerprint(room) !== options.expectedSubmissionFingerprint
      ) {
        throw new DomainError('SUBMISSIONS_CHANGED', '有成员刚更新了答案，请再次点击揭晓真相');
      }
      assertDomain(
        this.canHostRevealRoom(room),
        'SUBMISSIONS_PENDING',
        '已提交答案人数未超过半数，且仍有在线玩家未完成提交或跳过',
      );
      this.finalizeReveal(room, semanticEvaluations);
    });
  }

  advanceResult(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'result' && room.result, 'RESULT_ONLY', '当前不在揭晓阶段');
      if (room.result.stage === 'intro') room.result.stage = 'story';
      else if (room.result.stage === 'story') room.result.stage = 'scores';
      else return;
      this.touch(room);
    });
  }

  again(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, actor) => {
      this.assertCanReveal(room, playerId);
      assertDomain(room.phase === 'result', 'RESULT_ONLY', '本轮揭晓后才能再来一局');
      if (!actor.isHost) {
        room.players.forEach((member) => { member.isHost = member.id === actor.id; });
      }
      if (room.lockedStory && !room.playedStoryIds.includes(room.lockedStory.storyId)) {
        room.playedStoryIds.push(room.lockedStory.storyId);
      }
      room.phase = 'lobby';
      room.lobbyStage = 'nominate';
      room.candidates = [];
      room.votes = {};
      room.lockedStory = null;
      room.roundId = null;
      room.timeline = [];
      room.clues = [];
      room.submissions = {};
      room.result = null;
      room.questionSequence = 0;
      room.decisions = {};
      room.guideStates = {};
      room.validAnswerCount = 0;
      room.hintRequest = null;
      room.revealRequest = null;
      room.players.forEach((player) => { player.ready = true; });
      this.system(room, '已开启新一轮会话。');
    });
  }

  dissolve(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      room.phase = 'dissolved';
      room.roomScores = {};
      room.playedStoryIds = [];
      room.candidates = [];
      room.votes = {};
      this.touch(room);
    });
  }

  cleanupExpired(now = Date.now()): number {
    let count = 0;
    for (const room of this.repository.list()) {
      if (room.expiresAt > now) continue;
      this.repository.delete(room.code);
      this.liveRooms.delete(room.code);
      for (const player of room.players) this.playerRooms.delete(player.id);
      count += 1;
    }
    return count;
  }

  snapshot(room: RoomInternal, playerId: string): RoomSnapshot {
    const player = this.requirePlayer(room, playerId);
    const submissions: Record<string, SubmissionView> = {};
    for (const member of room.players) {
      const sub = room.submissions[member.id];
      const status = sub?.status ?? 'draft';
      submissions[member.id] = {
        status,
        submitCount: sub?.submitCount ?? (status === 'locked' ? 1 : 0),
      };
    }
    const own = room.submissions[playerId];
    const ownStatus = own?.status ?? 'draft';
    const mySubmission: SubmissionView = {
      status: ownStatus,
      draft: own ? { ...own.draft } : { ...EMPTY_DRAFT },
      submitCount: own?.submitCount ?? (ownStatus === 'locked' ? 1 : 0),
    };
    const result = room.result ? {
      stage: room.result.stage, intro: room.result.intro, rubricVersion: room.result.rubricVersion,
      ...(typeof room.result.hintCount === 'number' ? { hintCount: room.result.hintCount } : {}),
      ...(typeof room.result.totalQuestions === 'number' ? { totalQuestions: room.result.totalQuestions } : {}),
      ...(room.result.roundSummary ? { roundSummary: room.result.roundSummary } : {}),
      ...(room.result.stage !== 'intro' ? { answer: room.result.answer, path: room.result.path } : {}),
      ...(room.result.stage === 'scores' ? {
        rows: room.result.rows,
        winnerIds: room.result.winnerIds,
        ...(room.result.awards ? { awards: room.result.awards } : {}),
        ...(room.result.keyMoments ? { keyMoments: room.result.keyMoments } : {}),
      } : {}),
    } : null;
    const normalizedHintRequest = room.hintRequest ? this.normalizeHintRequest(room.hintRequest) : null;
    const normalizedRevealRequest = room.revealRequest ? this.normalizeRevealRequest(room.revealRequest) : null;
    return {
      code: room.code, phase: room.phase, lobbyStage: room.lobbyStage, meId: player.id,
      players: room.players.map(playerView), stories: STORIES.map(publicStory),
      candidates: room.candidates.map((candidate) => ({ storyId: candidate.storyId, nominatorIds: [...candidate.nominatorIds] })),
      votes: { ...room.votes }, lockedStory: room.lockedStory ? publicStory(room.lockedStory) : null,
      roundId: room.roundId ?? null,
      timeline: room.timeline.map((event) => ({ ...event })),
      clues: room.clues.map((clue) => ({ ...clue, pinnedBy: [...(clue.pinnedBy ?? [])] })),
      submissions, mySubmission, result, roomScores: { ...room.roomScores }, playedStoryIds: [...room.playedStoryIds], hostMode: this.hostMode,
      hintRequest: normalizedHintRequest ? {
        level: normalizedHintRequest.level,
        requesterId: normalizedHintRequest.requesterId,
        confirmedIds: [...normalizedHintRequest.confirmedIds],
        rejectedIds: [...normalizedHintRequest.rejectedIds],
        requiredVotes: this.hintRequiredVotes(room),
        focus: normalizedHintRequest.focus,
        status: normalizedHintRequest.status,
      } : null,
      revealRequest: normalizedRevealRequest ? {
        requesterId: normalizedRevealRequest.requesterId,
        confirmedIds: [...normalizedRevealRequest.confirmedIds],
        rejectedIds: [...normalizedRevealRequest.rejectedIds],
        requiredVotes: this.revealRequiredCount(room),
        status: normalizedRevealRequest.status,
      } : null,
      seq: room.seq,
    };
  }
}

export function asPublicError(error: unknown): { code: string; message: string } {
  if (error instanceof DomainError) return { code: error.code, message: error.message };
  return { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' };
}
