import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { FinalDraft } from '../shared/contracts.js';
import type { DecisionRecord } from './ai/adjudicator.js';
import type { GuideStateInternal, RoomInternal, RoomRepository } from './types.js';

const initialSchema = `
CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  lobby_stage TEXT NOT NULL,
  locked_story_json TEXT,
  result_json TEXT,
  room_scores_json TEXT NOT NULL,
  played_story_ids_json TEXT NOT NULL DEFAULT '[]',
  seq INTEGER NOT NULL,
  question_sequence INTEGER NOT NULL,
  valid_answer_count INTEGER NOT NULL DEFAULT 0,
  hint_request_json TEXT,
  reveal_request_json TEXT,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_rooms_expires ON rooms(expires_at);
CREATE TABLE players (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  player_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  color TEXT NOT NULL,
  seat INTEGER NOT NULL,
  is_host INTEGER NOT NULL,
  ready INTEGER NOT NULL,
  joined_at INTEGER NOT NULL,
  UNIQUE(room_code, seat),
  UNIQUE(room_code, color)
);
CREATE TABLE timeline_events (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(room_code, seq)
);
CREATE TABLE candidates (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  story_id TEXT NOT NULL,
  nominator_ids_json TEXT NOT NULL,
  PRIMARY KEY(room_code, story_id)
);
CREATE TABLE votes (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  choice TEXT NOT NULL,
  PRIMARY KEY(room_code, player_id)
);
CREATE TABLE submissions (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  status TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  PRIMARY KEY(room_code, player_id)
);
CREATE TABLE clues (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  source_question_id TEXT,
  creator_id TEXT NOT NULL,
  pinned_by_json TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE room_commands (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  dedup_key TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(room_code, dedup_key)
);
CREATE TABLE decisions (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  record_json TEXT NOT NULL,
  PRIMARY KEY(room_code, question_id)
);
CREATE TABLE guide_state (
  room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  milestone_id TEXT NOT NULL,
  auto_pushed INTEGER NOT NULL,
  last_auto_answer_count INTEGER NOT NULL,
  PRIMARY KEY(room_code, milestone_id)
);
`;

function parsePinnedBy(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.filter((item): item is string => typeof item === 'string')));
  } catch {
    return [];
  }
}

export class SQLiteRoomRepository implements RoomRepository {
  readonly db: Database.Database;

  constructor(path: string) {
    const filename = resolve(path);
    mkdirSync(dirname(filename), { recursive: true });
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 3000');
    const version = Number(this.db.pragma('user_version', { simple: true }));
    if (version > 4) throw new Error(`数据库版本 ${version} 高于当前支持版本 4`);
    if (version === 0) {
      this.db.transaction(() => {
        this.db.exec(initialSchema);
        this.db.pragma('user_version = 4');
      })();
    } else if (version < 4) {
      this.db.transaction(() => {
        if (version < 2) {
          this.db.exec("ALTER TABLE rooms ADD COLUMN played_story_ids_json TEXT NOT NULL DEFAULT '[]'");
        }
        if (version < 3) {
          this.db.exec("ALTER TABLE clues ADD COLUMN pinned_by_json TEXT NOT NULL DEFAULT '[]'");
        }
        if (version < 4) {
          this.db.exec('ALTER TABLE rooms ADD COLUMN reveal_request_json TEXT');
        }
        this.db.pragma('user_version = 4');
      })();
    }
    this.initializeSaveTransaction();
  }

  private saveTransaction!: (room: RoomInternal) => void;

  private initializeSaveTransaction(): void {
    this.saveTransaction = this.db.transaction((room: RoomInternal) => {
    this.db.prepare(`
      INSERT INTO rooms(code,phase,lobby_stage,locked_story_json,result_json,room_scores_json,played_story_ids_json,seq,question_sequence,valid_answer_count,hint_request_json,reveal_request_json,updated_at,expires_at)
      VALUES(@code,@phase,@lobbyStage,@lockedStory,@result,@roomScores,@playedStoryIds,@seq,@questionSequence,@validAnswerCount,@hintRequest,@revealRequest,@updatedAt,@expiresAt)
      ON CONFLICT(code) DO UPDATE SET phase=excluded.phase,lobby_stage=excluded.lobby_stage,locked_story_json=excluded.locked_story_json,result_json=excluded.result_json,room_scores_json=excluded.room_scores_json,played_story_ids_json=excluded.played_story_ids_json,seq=excluded.seq,question_sequence=excluded.question_sequence,valid_answer_count=excluded.valid_answer_count,hint_request_json=excluded.hint_request_json,reveal_request_json=excluded.reveal_request_json,updated_at=excluded.updated_at,expires_at=excluded.expires_at
    `).run({
      code: room.code,
      phase: room.phase,
      lobbyStage: room.lobbyStage,
      lockedStory: room.lockedStory
        ? JSON.stringify({ ...room.lockedStory, ...(room.roundId ? { __roundId: room.roundId } : {}) })
        : null,
      result: room.result ? JSON.stringify(room.result) : null,
      roomScores: JSON.stringify(room.roomScores),
      playedStoryIds: JSON.stringify(room.playedStoryIds),
      seq: room.seq,
      questionSequence: room.questionSequence,
      validAnswerCount: room.validAnswerCount,
      hintRequest: room.hintRequest ? JSON.stringify(room.hintRequest) : null,
      revealRequest: room.revealRequest ? JSON.stringify(room.revealRequest) : null,
      updatedAt: room.updatedAt,
      expiresAt: room.expiresAt,
    });
    for (const table of ['players', 'timeline_events', 'candidates', 'votes', 'submissions', 'clues', 'room_commands', 'decisions', 'guide_state']) {
      this.db.prepare(`DELETE FROM ${table} WHERE room_code = ?`).run(room.code);
    }
    const playerStatement = this.db.prepare('INSERT INTO players(room_code,player_id,token_hash,nickname,color,seat,is_host,ready,joined_at) VALUES(?,?,?,?,?,?,?,?,?)');
    for (const player of room.players) {
      playerStatement.run(room.code, player.id, player.tokenHash, player.nickname, player.color, player.seat, player.isHost ? 1 : 0, player.ready ? 1 : 0, player.joinedAt);
    }
    const eventStatement = this.db.prepare('INSERT INTO timeline_events(room_code,id,seq,type,payload_json,created_at) VALUES(?,?,?,?,?,?)');
    for (const event of room.timeline) eventStatement.run(room.code, event.id, event.seq, event.type, JSON.stringify(event), event.at);
    const candidateStatement = this.db.prepare('INSERT INTO candidates(room_code,story_id,nominator_ids_json) VALUES(?,?,?)');
    for (const candidate of room.candidates) candidateStatement.run(room.code, candidate.storyId, JSON.stringify(candidate.nominatorIds));
    const voteStatement = this.db.prepare('INSERT INTO votes(room_code,player_id,choice) VALUES(?,?,?)');
    for (const [playerId, choice] of Object.entries(room.votes)) voteStatement.run(room.code, playerId, choice);
    const submissionStatement = this.db.prepare('INSERT INTO submissions(room_code,player_id,status,draft_json) VALUES(?,?,?,?)');
    for (const [playerId, submission] of Object.entries(room.submissions)) {
      const payload = {
        ...submission.draft,
        ...(submission.submitCount ? { submitCount: submission.submitCount } : {}),
        ...(typeof submission.hintsUsedAtSubmit === 'number' ? { hintsUsedAtSubmit: submission.hintsUsedAtSubmit } : {}),
        ...(typeof submission.questionsAtSubmit === 'number' ? { questionsAtSubmit: submission.questionsAtSubmit } : {}),
      };
      submissionStatement.run(room.code, playerId, submission.status, JSON.stringify(payload));
    }
    const clueStatement = this.db.prepare('INSERT INTO clues(room_code,id,kind,category,title,source_question_id,creator_id,pinned_by_json) VALUES(?,?,?,?,?,?,?,?)');
    for (const clue of room.clues) {
      clueStatement.run(
        room.code,
        clue.id,
        clue.kind,
        clue.category,
        clue.title,
        clue.sourceQuestionId ?? null,
        clue.creatorId,
        JSON.stringify(clue.pinnedBy ?? []),
      );
    }
    const commandStatement = this.db.prepare('INSERT INTO room_commands(room_code,dedup_key,result_json,created_at) VALUES(?,?,?,?)');
    for (const [key, result] of room.commandResults) commandStatement.run(room.code, key, JSON.stringify({ value: result }), Date.now());
    const decisionStatement = this.db.prepare('INSERT INTO decisions(room_code,question_id,record_json) VALUES(?,?,?)');
    for (const [questionId, decision] of Object.entries(room.decisions)) decisionStatement.run(room.code, questionId, JSON.stringify(decision));
    const guideStatement = this.db.prepare('INSERT INTO guide_state(room_code,milestone_id,auto_pushed,last_auto_answer_count) VALUES(?,?,?,?)');
    for (const state of Object.values(room.guideStates)) guideStatement.run(room.code, state.milestoneId, state.autoPushed ? 1 : 0, state.lastAutoAnswerCount);
    });
  }

  get(code: string): RoomInternal | undefined {
    const row = this.db.prepare('SELECT * FROM rooms WHERE code = ?').get(code) as Record<string, unknown> | undefined;
    return row ? this.loadRoom(row) : undefined;
  }

  list(): RoomInternal[] {
    const rows = this.db.prepare('SELECT * FROM rooms ORDER BY updated_at').all() as Record<string, unknown>[];
    return rows.map((row) => this.loadRoom(row));
  }

  private loadRoom(row: Record<string, unknown>): RoomInternal {
    const code = String(row.code);
    const players = this.db.prepare('SELECT * FROM players WHERE room_code = ? ORDER BY seat').all(code) as Record<string, unknown>[];
    const timeline = this.db.prepare('SELECT payload_json FROM timeline_events WHERE room_code = ? ORDER BY seq').all(code) as { payload_json: string }[];
    const candidates = this.db.prepare('SELECT story_id,nominator_ids_json FROM candidates WHERE room_code = ?').all(code) as { story_id: string; nominator_ids_json: string }[];
    const votes = this.db.prepare('SELECT player_id,choice FROM votes WHERE room_code = ?').all(code) as { player_id: string; choice: string }[];
    const submissions = this.db.prepare('SELECT player_id,status,draft_json FROM submissions WHERE room_code = ?').all(code) as { player_id: string; status: RoomInternal['submissions'][string]['status']; draft_json: string }[];
    const clues = this.db.prepare('SELECT * FROM clues WHERE room_code = ?').all(code) as Record<string, unknown>[];
    const commands = this.db.prepare('SELECT dedup_key,result_json FROM room_commands WHERE room_code = ?').all(code) as { dedup_key: string; result_json: string }[];
    const decisions = this.db.prepare('SELECT question_id,record_json FROM decisions WHERE room_code = ?').all(code) as { question_id: string; record_json: string }[];
    const guides = this.db.prepare('SELECT * FROM guide_state WHERE room_code = ?').all(code) as Record<string, unknown>[];
    const rawLockedStory = row.locked_story_json
      ? JSON.parse(String(row.locked_story_json)) as Record<string, unknown>
      : null;
    const roundId = rawLockedStory && typeof rawLockedStory.__roundId === 'string'
      ? rawLockedStory.__roundId
      : null;
    if (rawLockedStory && '__roundId' in rawLockedStory) {
      delete rawLockedStory.__roundId;
    }
    return {
      code,
      phase: row.phase as RoomInternal['phase'],
      lobbyStage: row.lobby_stage as RoomInternal['lobbyStage'],
      players: players.map((player) => ({
        id: String(player.player_id),
        tokenHash: String(player.token_hash),
        nickname: String(player.nickname),
        color: player.color as RoomInternal['players'][number]['color'],
        seat: Number(player.seat),
        isHost: Boolean(player.is_host),
        ready: Boolean(player.ready),
        joinedAt: Number(player.joined_at),
        online: false,
      })),
      candidates: candidates.map((candidate) => ({ storyId: candidate.story_id, nominatorIds: JSON.parse(candidate.nominator_ids_json) })),
      votes: Object.fromEntries(votes.map((vote) => [vote.player_id, vote.choice])),
      lockedStory: rawLockedStory as RoomInternal['lockedStory'],
      roundId,
      timeline: timeline.map((event) => JSON.parse(event.payload_json)),
      clues: clues.map((clue) => ({
        id: String(clue.id),
        kind: clue.kind as RoomInternal['clues'][number]['kind'],
        category: clue.category as RoomInternal['clues'][number]['category'],
        title: String(clue.title),
        sourceQuestionId: clue.source_question_id ? String(clue.source_question_id) : undefined,
        creatorId: String(clue.creator_id),
        pinnedBy: parsePinnedBy(clue.pinned_by_json),
      })),
      submissions: Object.fromEntries(submissions.map((submission) => {
        const parsed = JSON.parse(submission.draft_json) as Partial<FinalDraft> & {
          submitCount?: unknown;
          hintsUsedAtSubmit?: unknown;
          questionsAtSubmit?: unknown;
        };
        const rawCount = typeof parsed.submitCount === 'number' && Number.isFinite(parsed.submitCount) && parsed.submitCount >= 0
          ? Math.floor(parsed.submitCount)
          : undefined;
        const hintsUsedAtSubmit = typeof parsed.hintsUsedAtSubmit === 'number' && Number.isFinite(parsed.hintsUsedAtSubmit) && parsed.hintsUsedAtSubmit >= 0
          ? Math.floor(parsed.hintsUsedAtSubmit)
          : undefined;
        const questionsAtSubmit = typeof parsed.questionsAtSubmit === 'number' && Number.isFinite(parsed.questionsAtSubmit) && parsed.questionsAtSubmit >= 0
          ? Math.floor(parsed.questionsAtSubmit)
          : undefined;
        const submitCount = rawCount ?? (submission.status === 'locked' ? 1 : 0);
        const draft: FinalDraft = {
          event: typeof parsed.event === 'string' ? parsed.event : '',
          people: typeof parsed.people === 'string' ? parsed.people : '',
          motive: typeof parsed.motive === 'string' ? parsed.motive : '',
          twist: typeof parsed.twist === 'string' ? parsed.twist : '',
        };
        return [submission.player_id, {
          status: submission.status,
          draft,
          submitCount,
          ...(hintsUsedAtSubmit !== undefined ? { hintsUsedAtSubmit } : {}),
          ...(questionsAtSubmit !== undefined ? { questionsAtSubmit } : {}),
        }];
      })),
      result: row.result_json ? JSON.parse(String(row.result_json)) : null,
      roomScores: JSON.parse(String(row.room_scores_json)),
      playedStoryIds: JSON.parse(String(row.played_story_ids_json ?? '[]')),
      seq: Number(row.seq),
      questionSequence: Number(row.question_sequence),
      commandResults: new Map(commands.map((command) => [command.dedup_key, (JSON.parse(command.result_json) as { value?: unknown }).value])),
      decisions: Object.fromEntries(decisions.map((decision) => [decision.question_id, JSON.parse(decision.record_json) as DecisionRecord])),
      guideStates: Object.fromEntries(guides.map((guide) => [String(guide.milestone_id), {
        milestoneId: String(guide.milestone_id) as GuideStateInternal['milestoneId'],
        autoPushed: Boolean(guide.auto_pushed),
        lastAutoAnswerCount: Number(guide.last_auto_answer_count),
      }])),
      validAnswerCount: Number(row.valid_answer_count),
      hintRequest: row.hint_request_json ? JSON.parse(String(row.hint_request_json)) : null,
      revealRequest: row.reveal_request_json ? JSON.parse(String(row.reveal_request_json)) : null,
      updatedAt: Number(row.updated_at),
      expiresAt: Number(row.expires_at),
    };
  }

  save(room: RoomInternal): void {
    this.saveTransaction(room);
  }

  delete(code: string): void {
    this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
  }

  deleteExpired(now = Date.now()): number {
    return this.db.prepare('DELETE FROM rooms WHERE expires_at <= ?').run(now).changes;
  }

  async backup(destination: string): Promise<void> {
    const filename = resolve(destination);
    mkdirSync(dirname(filename), { recursive: true });
    await this.db.backup(filename);
  }

  close(): void {
    this.db.close();
  }
}
