import type {
  CandidateView,
  ClueView,
  FinalDraft,
  HintFocus,
  KeyMoment,
  LobbyStage,
  PlayerView,
  ResultAward,
  ResultRow,
  RoomPhase,
  RevealStage,
  TimelineEvent,
} from '../shared/contracts.js';
import type { StoryDefinition } from './content.js';
import type { DecisionRecord } from './ai/adjudicator.js';

export interface GuideStateInternal {
  milestoneId: 'M1' | 'M2' | 'M3';
  autoPushed: boolean;
  lastAutoAnswerCount: number;
}

export interface HintRequestInternal {
  level: 1 | 2 | 3;
  requesterId: string;
  confirmedIds: string[];
  rejectedIds?: string[];
  focus?: HintFocus;
  status?: 'voting' | 'generating';
}

export interface RevealRequestInternal {
  requesterId: string;
  confirmedIds: string[];
  rejectedIds?: string[];
  status?: 'voting' | 'revealing';
}

export interface PlayerInternal extends PlayerView {
  tokenHash: string;
  connectionId?: string;
}

export interface SubmissionInternal {
  status: 'draft' | 'locked' | 'skip' | 'missing';
  draft: FinalDraft;
  submitCount?: number;
  hintsUsedAtSubmit?: number;
  questionsAtSubmit?: number;
}

export interface ResultInternal {
  stage: RevealStage;
  intro: string;
  answer: string;
  path: string[];
  rows: ResultRow[];
  winnerIds: string[];
  rubricVersion: string;
  hintCount?: number;
  totalQuestions?: number;
  roundSummary?: string;
  awards?: ResultAward[];
  keyMoments?: KeyMoment[];
}

export interface RoomInternal {
  code: string;
  phase: RoomPhase;
  lobbyStage: LobbyStage;
  players: PlayerInternal[];
  candidates: CandidateView[];
  votes: Record<string, string>;
  lockedStory: StoryDefinition | null;
  roundId?: string | null;
  timeline: TimelineEvent[];
  clues: ClueView[];
  submissions: Record<string, SubmissionInternal>;
  result: ResultInternal | null;
  roomScores: Record<string, number>;
  playedStoryIds: string[];
  seq: number;
  questionSequence: number;
  commandResults: Map<string, unknown>;
  decisions: Record<string, DecisionRecord>;
  guideStates: Record<string, GuideStateInternal>;
  validAnswerCount: number;
  hintRequest: HintRequestInternal | null;
  revealRequest: RevealRequestInternal | null;
  updatedAt: number;
  expiresAt: number;
}

export interface RoomRepository {
  get(code: string): RoomInternal | undefined;
  list(): RoomInternal[];
  save(room: RoomInternal): void;
  delete(code: string): void;
}

export class DomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export function assertDomain(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new DomainError(code, message);
}
