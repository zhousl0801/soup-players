import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  EMPTY_DRAFT,
  PLAYER_COLORS,
  type ClueCategory,
  type ClueView,
  type ColorId,
  type FinalDraft,
  type HostMode,
  type PlayerView,
  type ResultRow,
  type RoomSnapshot,
  type SubmissionView,
  type TimelineEvent,
} from '../shared/contracts.js';
import { adjudicate, type DecisionRecord } from './ai/adjudicator.js';
import { buildUnderstandRequest } from './ai/context.js';
import { publicStory, STORIES, type StoryDefinition } from './content.js';
import type { HostAnswer } from './host.js';
import { precisionForAttempts, rankRows, scoreSubmission } from './scoring.js';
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
      if (room) this.liveRooms.set(normalized, room);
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
      lockedStory: null, roundId: null, timeline: [], clues: [], submissions: {}, result: null, roomScores: {}, seq: 1,
      questionSequence: 0, commandResults: new Map(), decisions: {}, guideStates: {}, validAnswerCount: 0,
      hintRequest: null, updatedAt: now, expiresAt: now + this.ttlMs,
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
        assertDomain(room.phase === 'lobby', 'GAME_STARTED', '对局已经开始，新玩家不能进入');
        assertDomain(room.players.length < MAX_PLAYERS, 'ROOM_FULL', '房间的 8 个席位已经坐满');
        const occupiedSeats = new Set(room.players.map((player) => player.seat));
        const seat = Array.from({ length: MAX_PLAYERS }, (_, index) => index + 1).find((value) => !occupiedSeats.has(value));
        const occupiedColors = new Set(room.players.map((player) => player.color));
        const preferred = PLAYER_COLORS.find((item) => item.id === preferredColor && !occupiedColors.has(item.id));
        const color = preferred ?? PLAYER_COLORS.find((item) => !occupiedColors.has(item.id));
        assertDomain(seat && color, 'ROOM_FULL', '没有可用的席位或玩家颜色');
        const token = randomBytes(24).toString('base64url');
        const player: PlayerInternal = {
          id: randomUUID(), nickname, color: color.id, seat, isHost: false, ready: true, online: true,
          joinedAt: Date.now(), tokenHash: hashToken(token), connectionId,
        };
        const prevTimelineLength = room.timeline.length;
        const prevSeq = room.seq;
        const prevUpdatedAt = room.updatedAt;
        const prevExpiresAt = room.expiresAt;
        room.players.push(player);
        this.playerRooms.set(player.id, room.code);
        this.system(room, `${player.nickname} 加入了会话。`);
        try {
          this.repository.save(room);
        } catch (error) {
          room.players = room.players.filter((item) => item.id !== player.id);
          this.playerRooms.delete(player.id);
          room.timeline.length = prevTimelineLength;
          room.seq = prevSeq;
          room.updatedAt = prevUpdatedAt;
          room.expiresAt = prevExpiresAt;
          throw error;
        }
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
        this.touch(room);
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

  askQuestion(playerId: string, commandId: string | undefined, textInput: string): Promise<{ questionId: string; isNew: boolean }> {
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
        return { questionId: duplicate.questionId, isNew: false };
      }
      room.questionSequence += 1;
      const questionId = randomUUID();
      room.timeline.push({ ...this.base(room), type: 'question', actorId: playerId, questionId, number: room.questionSequence, text, askerIds: [playerId], status: 'pending' });
      return { questionId, isNew: true };
    });
  }

  sameQuestion(playerId: string, commandId: string | undefined, questionId: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      const question = this.question(room, questionId);
      if (!question.askerIds.includes(playerId)) question.askerIds.push(playerId);
      this.touch(room);
    });
  }

  retryQuestion(playerId: string, commandId: string | undefined, questionId: string): Promise<{ questionId: string; isNew: boolean }> {
    return this.mutate(playerId, commandId, (room) => {
      const question = this.question(room, questionId);
      assertDomain(question.status === 'failed', 'NOT_RETRYABLE', '这条问题当前不需要重试');
      question.status = 'pending';
      this.touch(room);
      return { questionId, isNew: true };
    });
  }

  hostWork(code: string, questionId: string) {
    return buildUnderstandRequest(this.requireRoom(code), questionId);
  }

  completeQuestion(code: string, questionId: string, input: HostAnswer | { answer: HostAnswer; decision: DecisionRecord }): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      if (room.phase !== 'game') return;
      const question = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.questionId === questionId);
      if (!question || question.status !== 'pending') return;
      const answer = 'answer' in input ? input.answer : input;
      const decision = 'decision' in input ? input.decision : null;
      question.status = 'answered';
      if (decision) room.decisions[questionId] = decision;
      room.timeline.push({ ...this.base(room), type: 'answer', questionId, number: question.number, answerType: answer.type, text: answer.text });
      if (decision?.factId && ['yes', 'no', 'both'].includes(answer.type)) {
        room.validAnswerCount += 1;
        this.maybeAutoHint(room);
      }
      this.repository.save(room);
    });
  }

  failQuestion(code: string, questionId: string, reason: 'AI_UNAVAILABLE' | 'AI_TIMEOUT' | 'AI_BUDGET_EXCEEDED' | 'AI_INVALID_OUTPUT' | 'ADJUDICATION_CONFLICT'): Promise<void> {
    const room = this.requireRoom(code);
    return this.enqueue(code, () => {
      const question = room.timeline.find((event): event is QuestionEvent => event.type === 'question' && event.questionId === questionId);
      if (!question || question.status !== 'pending') return;
      question.status = 'failed';
      const message = reason === 'AI_BUDGET_EXCEEDED' ? '主持人请求预算已用完，此问题保留，可稍后重试。' : '主持人暂时无法回答，此问题保留，可重试。';
      this.system(room, `#Q${question.number} ${message}`);
      this.repository.save(room);
    });
  }

  private maybeAutoHint(room: RoomInternal): void {
    if (!room.lockedStory) return;
    const covered = new Set(Object.values(room.decisions).filter((decision) => decision.factId && ['yes', 'no', 'both'].includes(decision.answerType)).map((decision) => decision.factId));
    let highest = -1;
    for (let index = 0; index < room.lockedStory.milestones.length; index += 1) {
      const milestone = room.lockedStory.milestones[index];
      if (!milestone?.requiredFactIds.every((id) => covered.has(id))) break;
      highest = index;
    }
    if (highest < 0) return;
    const milestone = room.lockedStory.milestones[highest];
    if (!milestone) return;
    const state = room.guideStates[milestone.milestoneId];
    if (!state || state.autoPushed || room.validAnswerCount - state.lastAutoAnswerCount < 3) return;
    state.autoPushed = true;
    state.lastAutoAnswerCount = room.validAnswerCount;
    room.timeline.push({ ...this.base(room), type: 'hint', level: (highest + 1) as 1 | 2 | 3, text: milestone.guide, trigger: 'auto' });
  }

  requestHint(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能请求提示');
      assertDomain(!room.hintRequest, 'HINT_REQUEST_EXISTS', '已有一条待确认提示请求');
      const used = room.timeline.filter((event) => event.type === 'hint' && event.trigger === 'manual').length;
      assertDomain(used < 3, 'HINTS_EXHAUSTED', '三级手动提示都已使用');
      room.hintRequest = { level: (used + 1) as 1 | 2 | 3, requesterId: playerId, confirmedIds: [] };
      this.system(room, `已发起 L${used + 1} 提示请求，需要另一位成员确认。`);
    });
  }

  confirmHint(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game' && room.lockedStory && room.hintRequest, 'NO_HINT_REQUEST', '当前没有待确认提示请求');
      const request = room.hintRequest;
      assertDomain(request.requesterId !== playerId, 'OTHER_PLAYER_REQUIRED', '需要另一位在线玩家确认');
      assertDomain(this.onlinePlayers(room).some((player) => player.id === playerId), 'PLAYER_OFFLINE', '离线玩家不能确认提示');
      if (!request.confirmedIds.includes(playerId)) request.confirmedIds.push(playerId);
      const text = room.lockedStory.manualHints[request.level - 1] as string;
      room.timeline.push({ ...this.base(room), type: 'hint', level: request.level, text, trigger: 'manual' });
      room.hintRequest = null;
    });
  }

  cancelHint(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room, player) => {
      assertDomain(room.hintRequest, 'NO_HINT_REQUEST', '当前没有待确认提示请求');
      assertDomain(room.hintRequest.requesterId === playerId || player.isHost, 'NOT_ALLOWED', '只有发起人或房主可以取消');
      room.hintRequest = null;
      this.touch(room);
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

  addClue(playerId: string, commandId: string | undefined, input: { title: string; category: ClueCategory; kind: 'fact' | 'hypothesis'; sourceQuestionId?: string }): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '对局开始后才可以整理线索');
      const title = cleanText(input.title, 120, '线索标题');
      const categories: ClueCategory[] = ['人物', '时间', '地点', '动机', '手法', '其他'];
      assertDomain(categories.includes(input.category), 'INVALID_CATEGORY', '请选择有效的线索分类');
      if (input.kind === 'fact') {
        assertDomain(input.sourceQuestionId, 'SOURCE_REQUIRED', '已确认线索必须关联一条公开回答');
        const answer = room.timeline.find((event): event is AnswerEvent => event.type === 'answer' && event.questionId === input.sourceQuestionId);
        assertDomain(answer, 'ANSWER_NOT_FOUND', '没有找到来源回答');
        assertDomain(['yes', 'no', 'both'].includes(answer.answerType), 'INVALID_FACT_SOURCE', '这条回答不能整理为已确认事实');
      }
      const clue: ClueView = { id: randomUUID(), kind: input.kind, category: input.category, title, sourceQuestionId: input.sourceQuestionId, creatorId: playerId };
      room.clues.push(clue);
      this.touch(room);
    });
  }

  saveDraft(playerId: string, commandId: string | undefined, draftInput: FinalDraft): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      assertDomain(room.phase === 'game', 'GAME_ONLY', '当前不能保存最终还原');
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
      const submission = room.submissions[playerId];
      assertDomain(submission && submission.status !== 'locked', 'SUBMISSION_LOCKED', '你的提交已经锁定');
      submission.status = 'skip';
      submission.draft = { ...EMPTY_DRAFT };
      this.touch(room);
    });
  }

  reveal(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      assertDomain(room.phase === 'game' && room.lockedStory, 'GAME_ONLY', '当前不能揭晓结果');
      const online = this.onlinePlayers(room);
      assertDomain(online.every((player) => ['locked', 'skip'].includes(room.submissions[player.id]?.status ?? 'draft')), 'SUBMISSIONS_PENDING', '仍有在线玩家没有锁定提交或选择不提交');
      for (const player of room.players) {
        const submission = room.submissions[player.id];
        if (submission && !['locked', 'skip'].includes(submission.status)) submission.status = 'missing';
      }
      const story = room.lockedStory as StoryDefinition;
      const rows: ResultRow[] = room.players.slice().sort((a, b) => a.seat - b.seat).map((player) => {
        const submission = room.submissions[player.id];
        assertDomain(submission, 'SUBMISSION_NOT_FOUND', '提交状态不完整');
        if (submission.status === 'locked') {
          const base = scoreSubmission(story, submission.draft);
          const contentScore = base.score;
          const submitCount = Math.max(1, submission.submitCount ?? 1);
          const precisionScore = precisionForAttempts(submitCount);
          const finalScore = contentScore > 0 ? Math.round(contentScore * (precisionScore / 100)) : 0;
          return {
            playerId: player.id,
            status: submission.status,
            draft: { ...submission.draft },
            score: finalScore,
            contentScore,
            precisionScore,
            submitCount,
            coreCausal: base.coreCausal,
            reverse: base.reverse,
            eligible: contentScore > 0,
            items: base.items.map((item) => ({ id: item.id, kind: item.kind, core: item.core, reverse: item.reverse, weight: item.weight, matched: item.matched })),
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
          items: story.rubric.map((item) => ({ id: item.id, kind: item.kind, core: item.core, reverse: item.reverse, weight: item.weight, matched: false })),
        };
      });
      const ranked = rankRows(rows.filter((row) => row.eligible));
      const best = ranked[0];
      const winnerIds = best
        ? ranked
          .filter((row) => row.score === best.score && row.coreCausal === best.coreCausal && row.reverse === best.reverse && (row.submitCount ?? 1) === (best.submitCount ?? 1))
          .map((row) => row.playerId)
        : [];
      for (const winnerId of winnerIds) room.roomScores[winnerId] = (room.roomScores[winnerId] ?? 0) + 1;
      room.result = { stage: 'scores', intro: story.intro, answer: story.answer, path: story.path, rows, winnerIds, rubricVersion: story.rubricVersion };
      room.phase = 'result';
      this.touch(room);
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
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      assertDomain(room.phase === 'result', 'RESULT_ONLY', '本轮揭晓后才能再来一局');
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
      room.players.forEach((player) => { player.ready = true; });
      this.system(room, '已开启新一轮会话。');
    });
  }

  dissolve(playerId: string, commandId?: string): Promise<void> {
    return this.mutate(playerId, commandId, (room) => {
      this.requireHost(room, playerId);
      room.phase = 'dissolved';
      room.roomScores = {};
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
      ...(room.result.stage !== 'intro' ? { answer: room.result.answer, path: room.result.path } : {}),
      ...(room.result.stage === 'scores' ? { rows: room.result.rows, winnerIds: room.result.winnerIds } : {}),
    } : null;
    return {
      code: room.code, phase: room.phase, lobbyStage: room.lobbyStage, meId: player.id,
      players: room.players.map(playerView), stories: STORIES.map(publicStory),
      candidates: room.candidates.map((candidate) => ({ storyId: candidate.storyId, nominatorIds: [...candidate.nominatorIds] })),
      votes: { ...room.votes }, lockedStory: room.lockedStory ? publicStory(room.lockedStory) : null,
      roundId: room.roundId ?? null,
      timeline: room.timeline.map((event) => ({ ...event })), clues: room.clues.map((clue) => ({ ...clue })),
      submissions, mySubmission, result, roomScores: { ...room.roomScores }, hostMode: this.hostMode,
      hintRequest: room.hintRequest ? { ...room.hintRequest, confirmedIds: [...room.hintRequest.confirmedIds] } : null,
      seq: room.seq,
    };
  }
}

export function asPublicError(error: unknown): { code: string; message: string } {
  if (error instanceof DomainError) return { code: error.code, message: error.message };
  return { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' };
}
