import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type AnswerEvent,
  type ClueCategory,
  type FinalDraft,
  type RoomSnapshot,
} from '../../shared/contracts';
import { commandId } from '../api';
import { useCommands } from '../command-context';
import { useFocusTrap } from '../use-focus-trap';
import { ClaudeMark, MemberAvatar } from './Claude';

const categories: ClueCategory[] = ['人物', '时间', '地点', '动机', '手法', '其他'];
type FilterTab = 'all' | 'question' | 'discussion';

function combineDraft(draft?: FinalDraft): string {
  if (!draft) return '';
  return [draft.event, draft.people, draft.motive, draft.twist].filter(Boolean).join('\n');
}

function readLocalDraft(key: string): string | null {
  try {
    const value = localStorage.getItem(key);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeLocalDraft(key: string, value: string): void {
  try {
    if (value.length > 0) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function removeLocalDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function buildFactTitle(answer: AnswerEvent, questionText?: string): string {
  const maxLen = 118;
  const answerClean = answer.text.trim().replace(/\s+/g, ' ');
  const questionClean = questionText?.trim().replace(/\s+/g, ' ') ?? '';
  if (!questionClean) {
    const fallback = `#Q${answer.number} · ${answerClean}`;
    return fallback.length <= maxLen ? fallback : `${fallback.slice(0, maxLen - 1)}…`;
  }
  const prefix = `#Q${answer.number} `;
  const arrow = ' → ';
  const budgetForQuestion = maxLen - prefix.length - arrow.length - answerClean.length;
  if (budgetForQuestion >= questionClean.length) {
    return `${prefix}${questionClean}${arrow}${answerClean}`;
  }
  if (budgetForQuestion >= 6) {
    return `${prefix}${questionClean.slice(0, budgetForQuestion - 1)}…${arrow}${answerClean}`;
  }
  const qSummary = questionClean.length > 24 ? `${questionClean.slice(0, 23)}…` : questionClean;
  const remainingForAnswer = maxLen - prefix.length - qSummary.length - arrow.length;
  const aSummary = answerClean.length > remainingForAnswer
    ? `${answerClean.slice(0, Math.max(1, remainingForAnswer - 1))}…`
    : answerClean;
  return `${prefix}${qSummary}${arrow}${aSummary}`;
}

function MenuIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="17" x2="20" y2="17" />
    </svg>
  );
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={open ? 'chevron open' : 'chevron'}
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function ArrowUpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden="true">
      <line x1="6" y1="6" x2="18" y2="18" />
      <line x1="18" y1="6" x2="6" y2="18" />
    </svg>
  );
}

interface GameProps {
  snapshot: RoomSnapshot;
  onLeave: () => void;
  onOpenSidebar: () => void;
}

export function Game({ snapshot, onLeave, onOpenSidebar }: GameProps) {
  const { run, busy } = useCommands();
  const me = snapshot.players.find((player) => player.id === snapshot.meId);
  const [tab, setTab] = useState<FilterTab>('all');
  const [mode, setMode] = useState<'question' | 'discussion'>('question');
  const [text, setText] = useState('');
  const [storyOpen, setStoryOpen] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const roundKey = `${snapshot.code}:${snapshot.roundId ?? snapshot.lockedStory?.storyId ?? ''}`;
  const draftStorageKey = `soup:draft:${roundKey}`;
  const [clueOpen, setClueOpen] = useState(false);
  const [seenClueIds, setSeenClueIds] = useState<Set<string>>(() => new Set(snapshot.clues.map((clue) => clue.id)));
  const [dismissedSubmitKey, setDismissedSubmitKey] = useState('');
  const [answerText, setAnswerText] = useState(() => readLocalDraft(draftStorageKey) ?? combineDraft(snapshot.mySubmission.draft));
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [hypothesis, setHypothesis] = useState('');
  const [category, setCategory] = useState<ClueCategory>('其他');
  const drawerRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const clueDrawerRef = useRef<HTMLElement>(null);
  const clueCloseRef = useRef<HTMLButtonElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const prevRoundKeyRef = useRef(roundKey);
  const prevTimelineLenRef = useRef(snapshot.timeline.length);
  const answerDirtyRef = useRef(Boolean(readLocalDraft(draftStorageKey)));
  const answerVersionRef = useRef(0);
  const pendingSubmitRef = useRef<{ text: string; commandId: string } | null>(null);
  const ownDraftKey = JSON.stringify(snapshot.mySubmission.draft);

  useEffect(() => {
    const saved = readLocalDraft(draftStorageKey);
    answerDirtyRef.current = Boolean(saved);
    pendingSubmitRef.current = null;
    setConfirmSubmit(false);
    setAnswerText(saved ?? combineDraft(snapshot.mySubmission.draft));
  }, [roundKey, draftStorageKey]);

  useEffect(() => {
    if (!answerDirtyRef.current && snapshot.mySubmission.draft) {
      setAnswerText(combineDraft(snapshot.mySubmission.draft));
    }
  }, [ownDraftKey]);

  useEffect(() => {
    if (!drawer) setConfirmSubmit(false);
  }, [drawer]);

  useEffect(() => {
    if (prevRoundKeyRef.current !== roundKey) {
      prevRoundKeyRef.current = roundKey;
      prevTimelineLenRef.current = snapshot.timeline.length;
      return;
    }
    const prevLen = prevTimelineLenRef.current;
    prevTimelineLenRef.current = snapshot.timeline.length;
    if (snapshot.timeline.length <= prevLen) return;

    const addedEvents = snapshot.timeline.slice(prevLen);
    const hasOwnMessage = addedEvents.some(
      (event) => (event.type === 'question' || event.type === 'discussion') && event.actorId === snapshot.meId,
    );
    if (!hasOwnMessage) return;

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    streamEndRef.current?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'end' });
  }, [roundKey, snapshot.meId, snapshot.timeline]);

  const factClues = snapshot.clues.filter((clue) => clue.kind === 'fact');
  const hypothesisClues = snapshot.clues.filter((clue) => clue.kind === 'hypothesis');
  const effectiveAnswers = useMemo(() => {
    const map = new Map<string, { answerType: AnswerEvent['answerType']; text: string }>();
    for (const event of snapshot.timeline) {
      if (event.type === 'answer') {
        map.set(event.questionId, { answerType: event.answerType, text: event.text });
      } else if (event.type === 'correction' && event.status === 'corrected' && event.newAnswerType) {
        const prev = map.get(event.questionId);
        map.set(event.questionId, {
          answerType: event.newAnswerType,
          text: event.newText ?? prev?.text ?? event.text,
        });
      }
    }
    return map;
  }, [snapshot.timeline]);
  const markedFactQuestionIds = useMemo(
    () => new Set(
      factClues
        .map((clue) => clue.sourceQuestionId)
        .filter((id): id is string => Boolean(id)),
    ),
    [factClues],
  );
  const otherLockedCount = snapshot.players.filter(
    (player) => player.id !== snapshot.meId && snapshot.submissions[player.id]?.status === 'locked',
  ).length;
  const cluesOrganized = factClues.length >= 1 && snapshot.clues.length >= 2;
  const autoHintCount = snapshot.timeline.filter((event) => event.type === 'hint' && event.trigger === 'auto').length;
  const submitSignalKey = (cluesOrganized || autoHintCount > 0 || otherLockedCount > 0)
    ? `org:${cluesOrganized ? 1 : 0}|hint:${autoHintCount}|locked:${otherLockedCount}`
    : '';

  useEffect(() => {
    if (!clueOpen) return;
    setSeenClueIds((prev) => {
      if (snapshot.clues.every((clue) => prev.has(clue.id))) return prev;
      const next = new Set(prev);
      for (const clue of snapshot.clues) next.add(clue.id);
      return next;
    });
  }, [clueOpen, snapshot.clues]);

  useEffect(() => {
    if (!submitSignalKey) {
      if (dismissedSubmitKey !== '') setDismissedSubmitKey('');
      return;
    }
    if (drawer && dismissedSubmitKey !== submitSignalKey) {
      setDismissedSubmitKey(submitSignalKey);
    }
  }, [drawer, submitSignalKey, dismissedSubmitKey]);

  useFocusTrap(clueOpen && !drawer, clueDrawerRef, clueCloseRef, () => setClueOpen(false));
  useFocusTrap(drawer, drawerRef, closeRef, () => setDrawer(false));

  const timeline = useMemo(() => snapshot.timeline.filter((event) => {
    if (tab === 'all') return true;
    if (tab === 'question') return ['question', 'answer', 'challenge', 'correction', 'hint'].includes(event.type);
    return event.type === 'discussion';
  }), [snapshot.timeline, tab]);

  if (!me || !snapshot.lockedStory) return null;
  const online = snapshot.players.filter((player) => player.online);
  const hostOnline = snapshot.players.some((player) => player.isHost && player.online);
  const canTriggerReveal = me.isHost || !hostOnline;
  const canReveal = online.every((player) => ['locked', 'skip'].includes(snapshot.submissions[player.id]?.status ?? 'draft'));
  const usedHints = snapshot.timeline.filter((event) => event.type === 'hint' && event.trigger === 'manual').length;
  const hintRequester = snapshot.hintRequest ? snapshot.players.find((player) => player.id === snapshot.hintRequest?.requesterId) : null;
  const hasUnreadClues = !clueOpen && snapshot.clues.some((clue) => clue.creatorId !== snapshot.meId && !seenClueIds.has(clue.id));
  const showSubmitNotify = !drawer
    && snapshot.mySubmission.status === 'draft'
    && submitSignalKey !== ''
    && submitSignalKey !== dismissedSubmitKey;

  async function send(): Promise<void> {
    if (!text.trim() || busy) return;
    const event = mode === 'question' ? 'question:ask' : 'chat:send';
    if (await run(event, { text })) setText('');
  }

  async function addFact(answer: AnswerEvent): Promise<void> {
    if (markedFactQuestionIds.has(answer.questionId)) return;
    const sourceQuestion = snapshot.timeline.find(
      (event) => event.type === 'question' && event.questionId === answer.questionId,
    );
    await run('clue:add', {
      kind: 'fact',
      category: '其他',
      title: buildFactTitle(answer, sourceQuestion?.type === 'question' ? sourceQuestion.text : undefined),
      sourceQuestionId: answer.questionId,
    });
  }

  function scrollToQuestion(questionId: string): void {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = document.getElementById(`question-${questionId}`);
    el?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'center' });
  }

  function jumpToQuestionFromClue(questionId: string): void {
    if (tab === 'discussion') setTab('all');
    const isNarrow = window.matchMedia('(max-width: 959px)').matches;
    if (isNarrow) {
      setClueOpen(false);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => scrollToQuestion(questionId));
      });
      return;
    }
    window.requestAnimationFrame(() => scrollToQuestion(questionId));
  }

  const isSubmitted = snapshot.mySubmission.status === 'locked';
  const mySubmitCount = snapshot.mySubmission.submitCount ?? (isSubmitted ? 1 : 0);
  const nextAttempt = mySubmitCount + 1;
  const submitLabel = isSubmitted
    ? `已提交${mySubmitCount > 0 ? ` · ${mySubmitCount} 次` : ''}`
    : snapshot.mySubmission.status === 'skip'
      ? '已跳过'
      : '提交答案';

  return (
    <div className="game-layout">
      <header className="game-topbar">
        <div className="game-topbar-left">
          <button type="button" className="icon-btn game-menu-btn" onClick={onOpenSidebar} aria-label="打开侧栏">
            <MenuIcon />
          </button>
          <button
            type="button"
            className="game-title-btn"
            aria-expanded={storyOpen}
            onClick={() => setStoryOpen((value) => !value)}
          >
            <span className="game-title-text">{snapshot.lockedStory.title}</span>
            <ChevronIcon open={storyOpen} />
          </button>
        </div>

        <div className="game-topbar-actions">
          <button
            type="button"
            className="btn btn-sm ghost notify-anchor"
            onClick={() => {
              setSeenClueIds(new Set(snapshot.clues.map((clue) => clue.id)));
              setClueOpen(true);
            }}
          >
            <span>线索{snapshot.clues.length > 0 ? ` ${snapshot.clues.length}` : ''}</span>
            {hasUnreadClues && (
              <span className="notify-dot" data-testid="clue-notify-dot" role="status" aria-label="有新线索" />
            )}
          </button>
          <button
            type="button"
            className={`btn btn-sm notify-anchor ${snapshot.mySubmission.status === 'draft' ? 'primary' : ''}`}
            title={showSubmitNotify ? '线索已整理，可准备提交答案' : undefined}
            onClick={() => {
              if (submitSignalKey) setDismissedSubmitKey(submitSignalKey);
              setDrawer(true);
            }}
          >
            <span>{submitLabel}</span>
            {showSubmitNotify && (
              <span className="notify-dot on-primary" data-testid="submit-notify-dot" role="status" aria-label="线索已整理，可提交答案" />
            )}
          </button>
          <button type="button" className="btn btn-sm ghost" onClick={onLeave}>离开</button>
        </div>
      </header>

      {storyOpen && (
        <section className="case-pinned" aria-label="案情背景">
          <div className="case-pinned-inner">
            <div className="case-pinned-avatar">
              <ClaudeMark size={18} color="#1F1E1D" label="主理人" />
            </div>
            <div className="case-pinned-content">
              <div className="case-pinned-head">
                <span className="topic-meta">{snapshot.lockedStory.difficulty} · {snapshot.lockedStory.theme}</span>
                <button
                  type="button"
                  className="inline-action case-pinned-toggle"
                  onClick={() => setStoryOpen(false)}
                  aria-label="收起案情背景"
                >
                  收起
                </button>
              </div>
              <p>{snapshot.lockedStory.noodle}</p>
            </div>
          </div>
        </section>
      )}

      <div className="chat-scroll">
        <div className="chat-stream">
          <div className="stream-filters" role="tablist" aria-label="消息筛选">
            {([['all', '全部'], ['question', '提问'], ['discussion', '讨论']] as [FilterTab, string][]).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={tab === value ? 'active' : ''}
                onClick={() => setTab(value)}
              >
                {label}
              </button>
            ))}
          </div>

          {timeline.map((event) => {
            if (event.type === 'discussion') {
              const author = snapshot.players.find((player) => player.id === event.actorId);
              return (
                <article className="msg-user-row" key={event.id}>
                  <div className="msg-user-layout">
                    <div className="msg-user-content">
                      <div className="msg-user-meta">
                        <span>{author?.nickname ?? '成员'}</span>
                        <span className="msg-private-badge">仅成员</span>
                      </div>
                      <div className="msg-user-bubble discussion">
                        <p>{event.text}</p>
                      </div>
                    </div>
                    <MemberAvatar name={author?.nickname ?? '成员'} color={author?.color ?? 'c1'} size="sm" className="msg-user-avatar" />
                  </div>
                </article>
              );
            }

            if (event.type === 'question') {
              const author = snapshot.players.find((player) => player.id === event.actorId);
              const isOwnAnswered = event.actorId === me.id && event.status === 'answered';
              const showActions = !isOwnAnswered || event.askerIds.length > 1 || event.status === 'failed';
              return (
                <article className="msg-user-row" id={`question-${event.questionId}`} key={event.id}>
                  <div className="msg-user-layout">
                    <div className="msg-user-content">
                      <div className="msg-user-meta">
                        <span className="msg-qnum">#Q{event.number}</span>
                        <span>{author?.nickname ?? '成员'}</span>
                        {event.status === 'pending' && <span className="msg-status">思考中…</span>}
                        {event.status === 'failed' && <span className="msg-status failed">待重试</span>}
                      </div>
                      <div className="msg-user-bubble">
                        <p>{event.text}</p>
                      </div>
                      {showActions && (
                        <div className="msg-user-actions">
                          {isOwnAnswered ? (
                            event.askerIds.length > 1 && (
                              <span className="msg-same-count">{event.askerIds.length} 人同问</span>
                            )
                          ) : (
                            <button
                              type="button"
                              className="inline-action"
                              disabled={busy}
                              onClick={() => void run('question:same', { questionId: event.questionId })}
                            >
                              同问{event.askerIds.length > 1 ? ` ${event.askerIds.length}` : ''}
                            </button>
                          )}
                          {event.status === 'failed' && (
                            <button
                              type="button"
                              className="inline-action accent"
                              disabled={busy}
                              onClick={() => void run('question:retry', { questionId: event.questionId })}
                            >
                              重试
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <MemberAvatar name={author?.nickname ?? '成员'} color={author?.color ?? 'c1'} size="sm" className="msg-user-avatar" />
                  </div>
                </article>
              );
            }

            if (event.type === 'answer') {
              const alreadyMarked = markedFactQuestionIds.has(event.questionId);
              const effective = effectiveAnswers.get(event.questionId) ?? { answerType: event.answerType, text: event.text };
              return (
                <article className="msg-assistant" key={event.id}>
                  <div className="msg-avatar-col"><ClaudeMark size={22} color="#1F1E1D" label="主理人" /></div>
                  <div className="msg-assistant-body">
                    <div className="msg-answer-head">
                      <button
                        type="button"
                        className="msg-ref-tag"
                        onClick={() => scrollToQuestion(event.questionId)}
                      >
                        #Q{event.number}
                      </button>
                    </div>
                    <p className="msg-assistant-text">{event.text}</p>
                    <div className="msg-assistant-actions">
                      {['yes', 'no', 'both'].includes(effective.answerType) && (
                        <button
                          type="button"
                          className={`inline-action ${alreadyMarked ? 'is-marked' : ''}`}
                          disabled={busy || alreadyMarked}
                          onClick={() => void addFact({ ...event, answerType: effective.answerType, text: effective.text })}
                        >
                          {alreadyMarked ? '已记为线索' : '记为线索'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="inline-action"
                        disabled={busy}
                        onClick={() => void run('answer:challenge', { questionId: event.questionId })}
                      >
                        复核
                      </button>
                    </div>
                  </div>
                </article>
              );
            }

            if (event.type === 'hint') {
              return (
                <article className="msg-hint-card" key={event.id}>
                  <ClaudeMark size={18} color="#1F1E1D" label="主理人" />
                  <div className="msg-hint-body">
                    <span className="msg-hint-label">L{event.level} 提示</span>
                    <p>{event.text}</p>
                  </div>
                </article>
              );
            }

            if (event.type === 'challenge') {
              const question = snapshot.timeline.find((item) => item.type === 'question' && item.questionId === event.questionId);
              return (
                <div className="msg-system" key={event.id}>
                  已对 {question?.type === 'question' ? `#Q${question.number}` : '该回答'} 提交复核
                </div>
              );
            }

            if (event.type === 'correction') {
              if (event.status === 'corrected') {
                const question = snapshot.timeline.find((item) => item.type === 'question' && item.questionId === event.questionId);
                return (
                  <article className="msg-correction-card" key={event.id} role="status">
                    <ClaudeMark size={18} color="#9c4221" label="主理人更正" />
                    <div className="msg-correction-body">
                      <span className="msg-correction-label">
                        复核更正{question?.type === 'question' ? ` · #Q${question.number}` : ''}
                      </span>
                      <p>{event.text}</p>
                    </div>
                  </article>
                );
              }
              return (
                <div className="msg-system" key={event.id}>{event.text}</div>
              );
            }

            return (
              <div className="msg-system" key={event.id}>{event.text}</div>
            );
          })}
          <div ref={streamEndRef} />
        </div>
      </div>

      <div className="composer-region">
        {snapshot.hintRequest && (
          <section className="hint-banner" aria-live="polite">
            <span>{hintRequester?.nickname ?? '成员'} 请求 L{snapshot.hintRequest.level} 提示，需另一位成员确认</span>
            <div className="hint-banner-actions">
              {snapshot.hintRequest.requesterId === me.id ? (
                <button type="button" className="btn btn-sm ghost" disabled={busy} onClick={() => void run('hint:cancel')}>取消</button>
              ) : (
                <button type="button" className="btn btn-sm primary" disabled={busy || !me.online} onClick={() => void run('hint:confirm')}>确认提示</button>
              )}
            </div>
          </section>
        )}

        <div className="claude-composer">
          <textarea
            aria-label="输入消息"
            rows={2}
            value={text}
            maxLength={mode === 'question' ? 500 : 1000}
            onChange={(event) => setText(event.target.value)}
            placeholder={mode === 'question' ? '提出一个是非问题…' : '和成员讨论推理…'}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="claude-composer-bar">
            <div className="composer-tools">
              <div className="mode-switch" role="group" aria-label="发送模式">
                <button
                  type="button"
                  aria-pressed={mode === 'question'}
                  className={mode === 'question' ? 'active' : ''}
                  onClick={() => setMode('question')}
                >
                  提问
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'discussion'}
                  className={mode === 'discussion' ? 'active' : ''}
                  onClick={() => setMode('discussion')}
                >
                  讨论
                </button>
              </div>
              <button
                type="button"
                className="hint-chip-btn"
                disabled={busy || usedHints >= 3 || Boolean(snapshot.hintRequest)}
                onClick={() => void run('hint:request')}
                title={usedHints >= 3 ? '提示已用完' : '发起提示请求'}
              >
                {usedHints >= 3 ? '提示已用完' : `提示 ${usedHints}/3`}
              </button>
            </div>
            <button
              type="button"
              className="send-circle-btn"
              aria-label="发送"
              disabled={busy || !text.trim()}
              onClick={() => void send()}
            >
              <ArrowUpIcon />
            </button>
          </div>
        </div>
      </div>

      {clueOpen && (
        <div className="drawer-mask" onClick={() => setClueOpen(false)}>
          <aside ref={clueDrawerRef} className="side-drawer clue-drawer" role="dialog" aria-modal="true" aria-labelledby="clue-drawer-title" onClick={(event) => event.stopPropagation()}>
            <div className="drawer-header">
              <h2 id="clue-drawer-title">线索</h2>
              <button ref={clueCloseRef} type="button" className="icon-btn" onClick={() => setClueOpen(false)} aria-label="关闭线索">
                <CloseIcon />
              </button>
            </div>

            <div className="clue-drawer-body">
              <div className="clue-section">
                <h3>已确认线索 ({factClues.length})</h3>
                {factClues.length === 0 ? (
                  <p className="empty-state">在回复下点击「记为线索」收录已确认事实。</p>
                ) : (
                  <div className="clue-list">
                    {factClues.map((clue) => {
                      const sourceQ = clue.sourceQuestionId
                        ? snapshot.timeline.find((event) => event.type === 'question' && event.questionId === clue.sourceQuestionId)
                        : undefined;
                      const creator = snapshot.players.find((player) => player.id === clue.creatorId);
                      return (
                        <article className="clue-item" key={clue.id}>
                          <div className="clue-item-head">
                            <span className="clue-kind fact">已确认</span>
                            {clue.sourceQuestionId ? (
                              <small className="clue-source-meta">
                                <span>{clue.category} · </span>
                                <button
                                  type="button"
                                  className="clue-source-btn"
                                  onClick={() => jumpToQuestionFromClue(clue.sourceQuestionId!)}
                                  aria-label={sourceQ?.type === 'question' ? `跳转到 #Q${sourceQ.number}` : '跳转到原问题'}
                                >
                                  {sourceQ?.type === 'question' ? `#Q${sourceQ.number}` : '原问题'}
                                </button>
                              </small>
                            ) : (
                              <small>{clue.category}</small>
                            )}
                          </div>
                          <strong>{clue.title}</strong>
                          <div className="clue-item-meta">
                            <span className="clue-creator">
                              <MemberAvatar name={creator?.nickname ?? '成员'} color={creator?.color ?? 'c1'} size="sm" />
                              <span>{creator?.nickname ?? '成员'}</span>
                            </span>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="clue-section">
                <h3>假设 ({hypothesisClues.length})</h3>
                {hypothesisClues.length === 0 ? (
                  <p className="empty-state">暂无假设记录。</p>
                ) : (
                  <div className="clue-list">
                    {hypothesisClues.map((clue) => {
                      const creator = snapshot.players.find((player) => player.id === clue.creatorId);
                      return (
                        <article className="clue-item" key={clue.id}>
                          <div className="clue-item-head">
                            <span className="clue-kind hypothesis">假设</span>
                            <small>{clue.category}</small>
                          </div>
                          <strong>{clue.title}</strong>
                          <div className="clue-item-meta">
                            <span className="clue-creator">
                              <MemberAvatar name={creator?.nickname ?? '成员'} color={creator?.color ?? 'c1'} size="sm" />
                              <span>{creator?.nickname ?? '成员'}</span>
                            </span>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <form
              className="hypothesis-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (!hypothesis.trim() || busy) return;
                void run('clue:add', { kind: 'hypothesis', category, title: hypothesis }).then((ok) => {
                  if (ok) setHypothesis('');
                });
              }}
            >
              <input
                aria-label="记录新线索"
                value={hypothesis}
                maxLength={120}
                onChange={(event) => setHypothesis(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.nativeEvent.isComposing) {
                    event.preventDefault();
                  }
                }}
                placeholder="记录一条线索或假设…"
              />
              <div className="hypothesis-form-bar">
                <div className="clue-tag-group" role="group" aria-label="线索分类">
                  {categories.map((item) => (
                    <button
                      key={item}
                      type="button"
                      className={`clue-tag ${category === item ? 'active' : ''}`}
                      aria-pressed={category === item}
                      onClick={() => setCategory(item)}
                    >
                      {item}
                    </button>
                  ))}
                </div>
                <button type="submit" className="btn btn-sm primary" disabled={busy || !hypothesis.trim()}>添加</button>
              </div>
            </form>
          </aside>
        </div>
      )}

      {drawer && (
        <div className="drawer-mask" onClick={() => setDrawer(false)}>
          <aside
            ref={drawerRef}
            className="side-drawer submission-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="submission-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="drawer-header">
              <div>
                <h2 id="submission-title">提交答案</h2>
                <p className="drawer-subtitle">提交前仅自己可见 · 提交次数越少，精准分越高</p>
              </div>
              <button ref={closeRef} type="button" className="icon-btn" onClick={() => setDrawer(false)} aria-label="关闭提交答案">
                <CloseIcon />
              </button>
            </div>

            <label className="draft-field answer-field">
              <textarea
                aria-label="你的推理答案"
                value={answerText}
                maxLength={4000}
                placeholder="完整写出你的推理：发生了什么、关键人物与关系、核心动机与反转…"
                onChange={(event) => {
                  const nextValue = event.target.value;
                  answerDirtyRef.current = true;
                  answerVersionRef.current += 1;
                  pendingSubmitRef.current = null;
                  writeLocalDraft(draftStorageKey, nextValue);
                  setAnswerText(nextValue);
                }}
              />
            </label>

            {confirmSubmit ? (
              <section className="submit-confirm" role="alert">
                <p>确定提交当前答案？（第 {nextAttempt} 次提交，提交次数越少，精准分越高）</p>
                <div className="submit-confirm-actions">
                  <button
                    type="button"
                    className="btn btn-sm ghost"
                    disabled={busy}
                    onClick={() => setConfirmSubmit(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm primary"
                    disabled={busy || !answerText.trim()}
                    onClick={() => {
                      const textAtSubmit = answerText;
                      const versionAtSubmit = answerVersionRef.current;
                      const storageKeyAtSubmit = draftStorageKey;
                      const cmdId = pendingSubmitRef.current?.text === textAtSubmit
                        ? pendingSubmitRef.current.commandId
                        : commandId();
                      pendingSubmitRef.current = { text: textAtSubmit, commandId: cmdId };
                      void run('submission:lock', {
                        commandId: cmdId,
                        draft: { event: textAtSubmit, people: '', motive: '', twist: '' },
                      }).then((ok) => {
                        if (!ok) return;
                        if (pendingSubmitRef.current?.commandId === cmdId) {
                          pendingSubmitRef.current = null;
                        }
                        if (answerVersionRef.current === versionAtSubmit) {
                          answerDirtyRef.current = false;
                          removeLocalDraft(storageKeyAtSubmit);
                        }
                        setConfirmSubmit(false);
                      });
                    }}
                  >
                    确认提交
                  </button>
                </div>
              </section>
            ) : (
              <div className="drawer-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy || !answerText.trim()}
                  onClick={() => setConfirmSubmit(true)}
                >
                  {isSubmitted ? '重新提交' : '提交答案'}
                </button>
              </div>
            )}

            <div className="submission-progress">
              <h3>提交进度</h3>
              {snapshot.players.map((player) => {
                const sub = snapshot.submissions[player.id];
                const status = sub?.status ?? 'draft';
                const attempts = Math.max(1, sub?.submitCount ?? 1);
                const statusText = status === 'locked'
                  ? `已提交 · ${attempts} 次`
                  : status === 'skip'
                    ? '已跳过'
                    : status === 'missing'
                      ? '缺交'
                      : '未提交';
                return (
                  <div className="standing-row" key={player.id}>
                    <span className="standing-player">
                      <MemberAvatar name={player.nickname} color={player.color} online={player.online} size="sm" />
                      <span>{player.nickname}</span>
                    </span>
                    <span className={`sub-status sub-${status}`}>{statusText}</span>
                  </div>
                );
              })}
              {canTriggerReveal && (
                <>
                  {!me.isHost && !hostOnline && (
                    <p className="drawer-subtitle reveal-hint">房主当前离线，在线成员可代为揭晓真相</p>
                  )}
                  <button
                    type="button"
                    className="btn primary full"
                    disabled={busy || revealing || !canReveal}
                    title={canReveal ? '' : '等待所有在线成员完成提交'}
                    onClick={() => {
                      setRevealing(true);
                      void run('result:reveal').finally(() => setRevealing(false));
                    }}
                  >
                    {revealing ? '正在评分并揭晓…' : '揭晓真相'}
                  </button>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
