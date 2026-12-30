export const PLAYER_COLORS = [
  { id: 'c1', value: '#7C8B74', name: '苔绿' },
  { id: 'c2', value: '#B8865E', name: '陶棕' },
  { id: 'c3', value: '#6E7F96', name: '雾蓝' },
  { id: 'c4', value: '#8B7895', name: '灰紫' },
  { id: 'c5', value: '#A77878', name: '豆沙' },
  { id: 'c6', value: '#718B8A', name: '青灰' },
  { id: 'c7', value: '#9A8B62', name: '麦黄' },
  { id: 'c8', value: '#70747C', name: '石灰' },
  { id: 'c9', value: '#4F6D9A', name: '靛蓝' },
  { id: 'c10', value: '#6B7F4E', name: '橄榄' },
  { id: 'c11', value: '#C46D53', name: '赤陶' },
  { id: 'c12', value: '#3F888F', name: '松石' },
  { id: 'c13', value: '#9A5B7C', name: '梅紫' },
  { id: 'c14', value: '#C48A3A', name: '琥珀' },
  { id: 'c15', value: '#B8545B', name: '绯红' },
  { id: 'c16', value: '#486369', name: '墨青' },
] as const;

export type ColorId = (typeof PLAYER_COLORS)[number]['id'];
export type RoomPhase = 'lobby' | 'game' | 'result' | 'dissolved';
export type LobbyStage = 'nominate' | 'vote';
export type RevealStage = 'intro' | 'story' | 'scores';
export type SubmissionStatus = 'draft' | 'locked' | 'skip' | 'missing';
export type AnswerType = 'yes' | 'no' | 'both' | 'irrelevant' | 'unknown' | 'split' | 'premise';
export type HostMode = 'demo' | 'openai-compatible';
export type TimelineTab = 'all' | 'question' | 'discussion' | 'system';
export type ClueCategory = '人物' | '时间' | '地点' | '动机' | '手法' | '其他';
export type HintFocus = 'auto' | 'people' | 'timeline' | 'motive' | 'anomaly';

export const HINT_FOCUS_OPTIONS: ReadonlyArray<{ id: HintFocus; label: string }> = [
  { id: 'auto', label: '主理人判断' },
  { id: 'people', label: '人物关系' },
  { id: 'timeline', label: '时间经过' },
  { id: 'motive', label: '核心动机' },
  { id: 'anomaly', label: '关键异常' },
] as const;

export const HINT_LEVEL_META: Record<1 | 2 | 3, { name: string; desc: string }> = {
  1: { name: '盲区指路', desc: '指出尚未探索的方向，不剧透核心反转' },
  2: { name: '复盘串联', desc: '结合已公开问答指出被忽略的异常或误区' },
  3: { name: '临门一脚', desc: '收窄到核心反转的最后一层，仍保留自己推破的乐趣' },
};

export const HINT_PRECISION_PENALTY = 5;

export interface PublicStory {
  storyId: string;
  title: string;
  theme: string;
  difficulty: string;
  noodle: string;
  bankVersion: string;
}

export interface PlayerView {
  id: string;
  nickname: string;
  color: ColorId;
  seat: number;
  isHost: boolean;
  ready: boolean;
  online: boolean;
  joinedAt: number;
}

export interface CandidateView {
  storyId: string;
  nominatorIds: string[];
}

export interface FinalDraft {
  event: string;
  people: string;
  motive: string;
  twist: string;
}

export interface SubmissionView {
  status: SubmissionStatus;
  draft?: FinalDraft;
  submitCount?: number;
  hintsUsedAtSubmit?: number;
  questionsAtSubmit?: number;
}

export interface DiscussionEvent {
  id: string;
  seq: number;
  type: 'discussion';
  at: number;
  actorId: string;
  text: string;
}

export interface QuestionEvent {
  id: string;
  seq: number;
  type: 'question';
  at: number;
  actorId: string;
  questionId: string;
  number: number;
  text: string;
  askerIds: string[];
  status: 'pending' | 'answered' | 'failed';
}

export interface AnswerEvent {
  id: string;
  seq: number;
  type: 'answer';
  at: number;
  questionId: string;
  number: number;
  answerType: AnswerType;
  text: string;
}

export interface SystemEvent {
  id: string;
  seq: number;
  type: 'system';
  at: number;
  text: string;
}

export interface HintEvent {
  id: string;
  seq: number;
  type: 'hint';
  at: number;
  level: 1 | 2 | 3;
  text: string;
  trigger: 'auto' | 'manual';
  focus?: HintFocus;
  focusLabel?: string;
  refQuestionId?: string;
  refQuestionNumber?: number;
  source?: 'ai' | 'fallback';
}

export interface ChallengeEvent {
  id: string;
  seq: number;
  type: 'challenge';
  at: number;
  questionId: string;
  actorId: string;
}

export interface CorrectionEvent {
  id: string;
  seq: number;
  type: 'correction';
  at: number;
  questionId: string;
  status: 'confirmed' | 'pending' | 'corrected';
  text: string;
  newAnswerType?: AnswerType;
  newText?: string;
}

export type TimelineEvent = DiscussionEvent | QuestionEvent | AnswerEvent | SystemEvent | HintEvent | ChallengeEvent | CorrectionEvent;

export interface HintRequestView {
  level: 1 | 2 | 3;
  requesterId: string;
  confirmedIds: string[];
  rejectedIds?: string[];
  requiredVotes?: number;
  focus?: HintFocus;
  status?: 'voting' | 'generating';
}

export interface RevealRequestView {
  requesterId: string;
  confirmedIds: string[];
  rejectedIds?: string[];
  requiredVotes?: number;
  status?: 'voting' | 'revealing';
}

export interface ClueView {
  id: string;
  kind: 'fact' | 'hypothesis';
  category: ClueCategory;
  title: string;
  sourceQuestionId?: string;
  creatorId: string;
  pinnedBy?: string[];
}

export function normalizeClueTitle(title: string): string {
  return title
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[。！？.!?]+$/, '')
    .trim()
    .toLowerCase();
}

export function normalizeFactClueKey(title: string): string {
  return normalizeClueTitle(title.trim().replace(/^#q\d+(?:[\s·]+|$)/i, ''));
}

export type RubricMatchStatus = 'full' | 'partial' | 'miss';

export interface RubricResultItem {
  id: string;
  kind: 'fact' | 'causal';
  core: boolean;
  reverse: boolean;
  weight: number;
  matched: boolean;
  matchStatus?: RubricMatchStatus;
  earnedWeight?: number;
  label?: string;
}

export interface PlayerContribution {
  totalQuestions: number;
  advancingQuestions: number;
  keyHitCount: number;
  keyHitNumbers: number[];
  factClueCount: number;
}

export type ResultAwardId = 'best_deduction' | 'icebreaker' | 'sharp_insight' | 'clue_hunter';

export interface ResultAward {
  id: ResultAwardId;
  title: string;
  playerId: string;
  detail: string;
}

export interface KeyMoment {
  questionId: string;
  questionNumber: number;
  actorId: string;
  questionText: string;
  factStatement: string;
}

export interface ResultRow {
  playerId: string;
  status: SubmissionStatus;
  draft: FinalDraft | null;
  score: number;
  contentScore?: number;
  contradictionPenalty?: number;
  contradictionNote?: string;
  earlyBonus?: number;
  precisionScore?: number;
  submitCount?: number;
  hintsUsedAtSubmit?: number;
  questionsAtSubmit?: number;
  coreCausal: number;
  reverse: number;
  eligible: boolean;
  feedback?: string;
  contribution?: PlayerContribution;
  items: RubricResultItem[];
}

export interface ResultView {
  stage: RevealStage;
  intro: string;
  answer?: string;
  path?: string[];
  rows?: ResultRow[];
  winnerIds?: string[];
  rubricVersion: string;
  hintCount?: number;
  totalQuestions?: number;
  roundSummary?: string;
  awards?: ResultAward[];
  keyMoments?: KeyMoment[];
}

export interface RoomSnapshot {
  code: string;
  phase: RoomPhase;
  lobbyStage: LobbyStage;
  meId: string;
  players: PlayerView[];
  stories: PublicStory[];
  candidates: CandidateView[];
  votes: Record<string, string>;
  lockedStory: PublicStory | null;
  roundId?: string | null;
  timeline: TimelineEvent[];
  clues: ClueView[];
  submissions: Record<string, SubmissionView>;
  mySubmission: SubmissionView;
  result: ResultView | null;
  roomScores: Record<string, number>;
  playedStoryIds: string[];
  hostMode: HostMode;
  hintRequest: HintRequestView | null;
  revealRequest: RevealRequestView | null;
  seq: number;
}

export interface SessionInfo {
  roomCode: string;
  playerId: string;
  token: string;
}

export interface CommandEnvelope {
  commandId?: string;
}

export interface NicknameCommand extends CommandEnvelope {
  nickname: string;
  color?: ColorId;
}

export interface JoinCommand extends NicknameCommand {
  code: string;
}

export interface ResumeCommand extends CommandEnvelope {
  code: string;
  token: string;
}

export interface IdentityCommand extends CommandEnvelope {
  nickname: string;
  color: ColorId;
}

export interface NominateCommand extends CommandEnvelope {
  storyId: string | null;
}

export interface VoteCommand extends CommandEnvelope {
  storyId: string | 'abstain';
}

export interface TextCommand extends CommandEnvelope {
  text: string;
}

export interface QuestionCommand extends TextCommand {}

export interface SameQuestionCommand extends CommandEnvelope {
  questionId: string;
}

export interface ClueCommand extends CommandEnvelope {
  title: string;
  category: ClueCategory;
  kind: 'fact' | 'hypothesis';
  sourceQuestionId?: string;
}

export interface CluePinCommand extends CommandEnvelope {
  clueId: string;
  pinned: boolean;
}

export interface SaveDraftCommand extends CommandEnvelope {
  draft: FinalDraft;
}

export interface StoryCommand extends CommandEnvelope {
  storyId: string;
}

export interface HintRequestCommand extends CommandEnvelope {
  focus?: HintFocus;
}

export interface AckSuccess<T = undefined> {
  ok: true;
  data?: T;
}

export interface AckFailure {
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export type Ack<T = undefined> = AckSuccess<T> | AckFailure;

export interface JoinResult extends SessionInfo {
  snapshot: RoomSnapshot;
}

export interface ClientToServerEvents {
  'room:create': (payload: NicknameCommand, ack: (result: Ack<JoinResult>) => void) => void;
  'room:join': (payload: JoinCommand, ack: (result: Ack<JoinResult>) => void) => void;
  'room:resume': (payload: ResumeCommand, ack: (result: Ack<JoinResult>) => void) => void;
  'room:leave': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'room:kick-offline': (payload: CommandEnvelope & { playerId: string }, ack: (result: Ack) => void) => void;
  'room:dissolve': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'room:again': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'player:identity': (payload: IdentityCommand, ack: (result: Ack) => void) => void;
  'player:ready': (payload: CommandEnvelope & { ready: boolean }, ack: (result: Ack) => void) => void;
  'lobby:nominate': (payload: NominateCommand, ack: (result: Ack) => void) => void;
  'lobby:start-vote': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'lobby:back-nominate': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'lobby:vote': (payload: VoteCommand, ack: (result: Ack) => void) => void;
  'lobby:start-game': (payload: CommandEnvelope & { storyId?: string }, ack: (result: Ack) => void) => void;
  'chat:send': (payload: TextCommand, ack: (result: Ack) => void) => void;
  'question:ask': (payload: QuestionCommand, ack: (result: Ack) => void) => void;
  'question:same': (payload: SameQuestionCommand, ack: (result: Ack) => void) => void;
  'question:retry': (payload: SameQuestionCommand, ack: (result: Ack) => void) => void;
  'answer:challenge': (payload: SameQuestionCommand, ack: (result: Ack) => void) => void;
  'hint:request': (payload: HintRequestCommand, ack: (result: Ack) => void) => void;
  'hint:confirm': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'hint:reject': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'hint:cancel': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'reveal:request': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'reveal:confirm': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'reveal:reject': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'reveal:cancel': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'clue:add': (payload: ClueCommand, ack: (result: Ack) => void) => void;
  'clue:pin': (payload: CluePinCommand, ack: (result: Ack) => void) => void;
  'submission:save': (payload: SaveDraftCommand, ack: (result: Ack) => void) => void;
  'submission:lock': (payload: SaveDraftCommand, ack: (result: Ack) => void) => void;
  'submission:skip': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'result:reveal': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
  'result:advance': (payload: CommandEnvelope, ack: (result: Ack) => void) => void;
}

export interface ServerToClientEvents {
  'room:snapshot': (snapshot: RoomSnapshot) => void;
}

export const EMPTY_DRAFT: FinalDraft = {
  event: '',
  people: '',
  motive: '',
  twist: '',
};
