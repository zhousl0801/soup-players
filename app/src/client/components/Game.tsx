import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  HINT_FOCUS_OPTIONS,
  HINT_LEVEL_META,
  HINT_PRECISION_PENALTY,
  normalizeClueTitle,
  normalizeFactClueKey,
  type AnswerEvent,
  type ClueCategory,
  type ClueView,
  type FinalDraft,
  type HintEvent,
  type HintFocus,
  type RoomSnapshot,
  type TimelineEvent,
} from '../../shared/contracts';
import { commandId } from '../api';
import { useCommands } from '../command-context';
import { ClaudeMark, MemberAvatar } from './Claude';

const categories: ClueCategory[] = ['人物', '时间', '地点', '动机', '手法', '其他'];
const BOTTOM_THRESHOLD = 48;
type FilterTab = 'all' | 'question' | 'discussion';

function matchesFilterTab(event: TimelineEvent, tab: FilterTab): boolean {
  if (tab === 'all') return true;
  if (tab === 'question') return ['question', 'answer', 'challenge', 'correction', 'hint'].includes(event.type);
  return event.type === 'discussion';
}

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

function ArrowDownIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <polyline points="19 12 12 19 5 12" />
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
  const [activeTray, setActiveTray] = useState<'clue' | 'submission' | null>(null);
  const [trayHeight, setTrayHeight] = useState<number | null>(null);
  const clueOpen = activeTray === 'clue';
  const drawer = activeTray === 'submission';
  const roundKey = `${snapshot.code}:${snapshot.roundId ?? snapshot.lockedStory?.storyId ?? ''}`;
  const draftStorageKey = `soup:draft:${roundKey}`;
  const [seenClueIds, setSeenClueIds] = useState<Set<string>>(() => new Set(snapshot.clues.map((clue) => clue.id)));
  const [dismissedSubmitKey, setDismissedSubmitKey] = useState('');
  const [answerText, setAnswerText] = useState(() => readLocalDraft(draftStorageKey) ?? combineDraft(snapshot.mySubmission.draft));
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [hypothesis, setHypothesis] = useState('');
  const [category, setCategory] = useState<ClueCategory>('其他');
  const [clueFilter, setClueFilter] = useState<'all' | 'pinned'>('all');
  const [hypothesisNotice, setHypothesisNotice] = useState<string | null>(null);
  const hypothesisNoticeTimerRef = useRef<number | null>(null);
  const [hintPanelOpen, setHintPanelOpen] = useState(false);
  const [hintFocus, setHintFocus] = useState<HintFocus>('auto');
  const hintPopoverRef = useRef<HTMLDivElement>(null);
  const hintTriggerRef = useRef<HTMLButtonElement>(null);
  const trayRef = useRef<HTMLElement>(null);
  const trayCloseRef = useRef<HTMLButtonElement>(null);
  const trayReturnFocusRef = useRef<HTMLElement | null>(null);
  const trayDragRef = useRef<{ startY: number; startHeight: number } | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const programmaticTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const tabRef = useRef<FilterTab>(tab);
  tabRef.current = tab;
  const prevRoundKeyRef = useRef<string | null>(null);
  const prevTimelineLenRef = useRef(snapshot.timeline.length);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [unreadCount, setUnreadCount] = useState(0);
  const answerDirtyRef = useRef(Boolean(readLocalDraft(draftStorageKey)));
  const answerVersionRef = useRef(0);
  const pendingSubmitRef = useRef<{ text: string; commandId: string } | null>(null);
  const ownDraftKey = JSON.stringify(snapshot.mySubmission.draft);

  const checkNearBottom = useCallback(
    (el: HTMLElement): boolean => el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD,
    [],
  );

  const clearProgrammaticScroll = useCallback(() => {
    programmaticScrollRef.current = false;
    if (programmaticTimerRef.current !== null) {
      window.clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
  }, []);

  const scrollToBottom = useCallback((behavior: 'auto' | 'smooth') => {
    const el = chatScrollRef.current;
    if (!el) return;
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const resolvedBehavior = prefersReduced ? 'auto' : behavior;
    clearProgrammaticScroll();
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    setUnreadCount(0);
    if (resolvedBehavior === 'auto') {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    programmaticScrollRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    programmaticTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
      programmaticTimerRef.current = null;
      const current = chatScrollRef.current;
      if (!current) return;
      const near = checkNearBottom(current);
      isAtBottomRef.current = near;
      setIsAtBottom(near);
      if (near) setUnreadCount(0);
    }, 650);
  }, [checkNearBottom, clearProgrammaticScroll]);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const prevTop = lastScrollTopRef.current;
    lastScrollTopRef.current = currentTop;

    const near = checkNearBottom(el);
    if (near) {
      clearProgrammaticScroll();
      if (!isAtBottomRef.current) {
        isAtBottomRef.current = true;
        setIsAtBottom(true);
      }
      setUnreadCount((count) => (count === 0 ? 0 : 0));
      return;
    }

    if (programmaticScrollRef.current && currentTop >= prevTop - 2) {
      return;
    }

    clearProgrammaticScroll();
    if (isAtBottomRef.current) {
      isAtBottomRef.current = false;
      setIsAtBottom(false);
    }
  }, [checkNearBottom, clearProgrammaticScroll]);

  const clearHypothesisNotice = useCallback(() => {
    if (hypothesisNoticeTimerRef.current !== null) {
      window.clearTimeout(hypothesisNoticeTimerRef.current);
      hypothesisNoticeTimerRef.current = null;
    }
    setHypothesisNotice(null);
  }, []);

  const showHypothesisNotice = useCallback((message: string) => {
    clearHypothesisNotice();
    setHypothesisNotice(message);
    hypothesisNoticeTimerRef.current = window.setTimeout(() => {
      hypothesisNoticeTimerRef.current = null;
      setHypothesisNotice(null);
    }, 4000);
  }, [clearHypothesisNotice]);

  useEffect(() => () => {
    clearProgrammaticScroll();
    if (hypothesisNoticeTimerRef.current !== null) {
      window.clearTimeout(hypothesisNoticeTimerRef.current);
      hypothesisNoticeTimerRef.current = null;
    }
  }, [clearProgrammaticScroll]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const current = chatScrollRef.current;
      if (!current) return;
      if (isAtBottomRef.current) {
        current.scrollTop = current.scrollHeight;
        lastScrollTopRef.current = current.scrollTop;
        return;
      }
      if (checkNearBottom(current)) {
        clearProgrammaticScroll();
        isAtBottomRef.current = true;
        setIsAtBottom(true);
        setUnreadCount(0);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [checkNearBottom, clearProgrammaticScroll]);

  useEffect(() => {
    const saved = readLocalDraft(draftStorageKey);
    answerDirtyRef.current = Boolean(saved);
    pendingSubmitRef.current = null;
    setConfirmSubmit(false);
    setHintPanelOpen(false);
    setHintFocus('auto');
    setClueFilter('all');
    clearHypothesisNotice();
    setAnswerText(saved ?? combineDraft(snapshot.mySubmission.draft));
  }, [roundKey, draftStorageKey, clearHypothesisNotice]);

  useEffect(() => {
    if (snapshot.hintRequest) {
      setHintPanelOpen(false);
    }
  }, [snapshot.hintRequest]);

  useEffect(() => {
    if (!hintPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHintPanelOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        hintPopoverRef.current?.contains(target)
        || hintTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setHintPanelOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [hintPanelOpen]);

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
      scrollToBottom('auto');
      return;
    }
    const prevLen = prevTimelineLenRef.current;
    prevTimelineLenRef.current = snapshot.timeline.length;
    if (snapshot.timeline.length <= prevLen) return;

    const addedEvents = snapshot.timeline.slice(prevLen);
    const hasOwnMessage = addedEvents.some(
      (event) => (event.type === 'question' || event.type === 'discussion') && event.actorId === snapshot.meId,
    );
    const visibleAddedCount = addedEvents.filter((event) => matchesFilterTab(event, tabRef.current)).length;

    if (hasOwnMessage) {
      scrollToBottom('smooth');
      return;
    }

    if (visibleAddedCount === 0) return;

    if (isAtBottomRef.current) {
      scrollToBottom('smooth');
      return;
    }

    setUnreadCount((count) => count + visibleAddedCount);
    setIsAtBottom(false);
  }, [roundKey, scrollToBottom, snapshot.meId, snapshot.timeline]);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    if (isAtBottomRef.current) {
      scrollToBottom('auto');
      return;
    }
    const near = checkNearBottom(el);
    isAtBottomRef.current = near;
    setIsAtBottom(near);
    if (near) setUnreadCount(0);
  }, [checkNearBottom, scrollToBottom, tab]);

  const factClues = useMemo(
    () => snapshot.clues.filter((clue) => clue.kind === 'fact'),
    [snapshot.clues],
  );
  const hypothesisClues = useMemo(
    () => snapshot.clues.filter((clue) => clue.kind === 'hypothesis'),
    [snapshot.clues],
  );
  const myPinnedCount = useMemo(
    () => snapshot.clues.filter((clue) => clue.pinnedBy?.includes(snapshot.meId)).length,
    [snapshot.clues, snapshot.meId],
  );
  const visibleFactClues = useMemo(
    () => (clueFilter === 'pinned'
      ? factClues.filter((clue) => clue.pinnedBy?.includes(snapshot.meId))
      : factClues),
    [clueFilter, factClues, snapshot.meId],
  );
  const visibleHypothesisClues = useMemo(
    () => (clueFilter === 'pinned'
      ? hypothesisClues.filter((clue) => clue.pinnedBy?.includes(snapshot.meId))
      : hypothesisClues),
    [clueFilter, hypothesisClues, snapshot.meId],
  );
  const questionTextById = useMemo(() => {
    const map = new Map<string, string>();
    for (const event of snapshot.timeline) {
      if (event.type === 'question') {
        map.set(event.questionId, event.text);
      }
    }
    return map;
  }, [snapshot.timeline]);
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
  const factClueByQuestionId = useMemo(() => {
    const map = new Map<string, ClueView>();
    for (const clue of factClues) {
      if (clue.sourceQuestionId && !map.has(clue.sourceQuestionId)) {
        map.set(clue.sourceQuestionId, clue);
      }
    }
    return map;
  }, [factClues]);
  const factClueByKey = useMemo(() => {
    const map = new Map<string, ClueView>();
    for (const clue of factClues) {
      const key = normalizeFactClueKey(clue.title);
      if (key && !map.has(key)) {
        map.set(key, clue);
      }
    }
    return map;
  }, [factClues]);
  const findMatchingFactClue = useCallback((answer: AnswerEvent, effectiveText: string): ClueView | undefined => {
    const byId = factClueByQuestionId.get(answer.questionId);
    if (byId) return byId;
    const key = normalizeFactClueKey(buildFactTitle({ ...answer, text: effectiveText }, questionTextById.get(answer.questionId)));
    return key ? factClueByKey.get(key) : undefined;
  }, [factClueByKey, factClueByQuestionId, questionTextById]);
  const otherLockedCount = snapshot.players.filter(
    (player) => player.id !== snapshot.meId && snapshot.submissions[player.id]?.status === 'locked',
  ).length;
  const cluesOrganized = factClues.length >= 1 && snapshot.clues.length >= 2;
  const submitSignalKey = (cluesOrganized || otherLockedCount > 0)
    ? `org:${cluesOrganized ? 1 : 0}|locked:${otherLockedCount}`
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

  const closeTray = useCallback((restoreFocus = false) => {
    setActiveTray(null);
    if (restoreFocus) {
      const target = trayReturnFocusRef.current;
      trayReturnFocusRef.current = null;
      if (target?.isConnected) {
        window.requestAnimationFrame(() => target.focus());
      }
    }
  }, []);

  const toggleTray = useCallback((next: 'clue' | 'submission') => {
    setActiveTray((current) => {
      if (current === next) return null;
      if (current === null) {
        trayReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!activeTray) return;
    trayCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || hintPanelOpen) return;
      event.preventDefault();
      closeTray(true);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [activeTray, closeTray, hintPanelOpen]);

  function startTrayResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const trayEl = trayRef.current;
    if (!trayEl) return;
    event.preventDefault();
    const startHeight = trayEl.getBoundingClientRect().height;
    trayDragRef.current = { startY: event.clientY, startHeight };
    const onMove = (moveEvent: PointerEvent) => {
      const drag = trayDragRef.current;
      if (!drag) return;
      const minH = 200;
      const maxH = Math.max(260, Math.round(window.innerHeight * 0.68));
      const next = Math.min(maxH, Math.max(minH, Math.round(drag.startHeight + (drag.startY - moveEvent.clientY))));
      setTrayHeight(next);
    };
    const onUp = () => {
      trayDragRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  const timeline = useMemo(
    () => snapshot.timeline.filter((event) => matchesFilterTab(event, tab)),
    [snapshot.timeline, tab],
  );

  if (!me || !snapshot.lockedStory) return null;
  const online = snapshot.players.filter((player) => player.online);
  const onlineIds = new Set(online.map((player) => player.id));
  const hostOnline = snapshot.players.some((player) => player.isHost && player.online);
  const canTriggerReveal = me.isHost || !hostOnline;
  const onlineCount = online.length;
  const revealRequiredVotes = onlineCount > 0 ? Math.floor(onlineCount / 2) + 1 : 0;
  const onlineLockedCount = online.filter((player) => snapshot.submissions[player.id]?.status === 'locked').length;
  const allOnlineResolved = onlineCount > 0 && online.every((player) => ['locked', 'skip'].includes(snapshot.submissions[player.id]?.status ?? 'draft'));
  const canHostReveal = onlineCount > 0 && (onlineLockedCount >= revealRequiredVotes || allOnlineResolved);
  const revealRequest = snapshot.revealRequest;
  const isRevealing = revealRequest?.status === 'revealing';
  const revealRequester = revealRequest ? snapshot.players.find((player) => player.id === revealRequest.requesterId) : null;
  const revealRequestConfirmed = revealRequest
    ? Array.from(new Set([revealRequest.requesterId, ...revealRequest.confirmedIds]))
    : [];
  const revealRequestRejected = revealRequest?.rejectedIds ?? [];
  const revealOnlineConfirmed = revealRequestConfirmed.filter((id) => onlineIds.has(id)).length;
  const revealOnlineRejected = revealRequestRejected.filter((id) => onlineIds.has(id)).length;
  const revealVoteRequired = revealRequest?.requiredVotes ?? revealRequiredVotes;
  const hintEvents = snapshot.timeline.filter((event): event is HintEvent => event.type === 'hint');
  const usedHints = hintEvents.length;
  const nextHintLevel = Math.min(3, usedHints + 1) as 1 | 2 | 3;
  const hintRequester = snapshot.hintRequest ? snapshot.players.find((player) => player.id === snapshot.hintRequest?.requesterId) : null;
  const hintRequestConfirmed = snapshot.hintRequest
    ? Array.from(new Set([snapshot.hintRequest.requesterId, ...snapshot.hintRequest.confirmedIds]))
    : [];
  const hintRequestRejected = snapshot.hintRequest?.rejectedIds ?? [];
  const hintOnlineConfirmed = hintRequestConfirmed.filter((id) => onlineIds.has(id)).length;
  const hintOnlineRejected = hintRequestRejected.filter((id) => onlineIds.has(id)).length;
  const hintRequiredVotes = snapshot.hintRequest?.requiredVotes
    ?? (online.length <= 1 ? 1 : online.length <= 3 ? 2 : Math.ceil(online.length / 2));
  const hintReqFocusLabel = snapshot.hintRequest?.focus && snapshot.hintRequest.focus !== 'auto'
    ? HINT_FOCUS_OPTIONS.find((item) => item.id === snapshot.hintRequest?.focus)?.label
    : undefined;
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
    const matched = findMatchingFactClue(answer, answer.text);
    if (matched) {
      if (!matched.pinnedBy?.includes(snapshot.meId)) {
        await run('clue:pin', { clueId: matched.id, pinned: true });
      }
      return;
    }
    await run('clue:add', {
      kind: 'fact',
      category: '其他',
      title: buildFactTitle(answer, questionTextById.get(answer.questionId)),
      sourceQuestionId: answer.questionId,
    });
  }

  function scrollToQuestion(questionId: string): void {
    clearProgrammaticScroll();
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = document.getElementById(`question-${questionId}`);
    el?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'center' });
  }

  function jumpToQuestionFromClue(questionId: string): void {
    if (tab === 'discussion') setTab('all');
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
            className={`btn btn-sm notify-anchor ${clueOpen ? 'selected-soft' : 'ghost'}`}
            aria-expanded={clueOpen}
            onClick={() => {
              setSeenClueIds(new Set(snapshot.clues.map((clue) => clue.id)));
              toggleTray('clue');
            }}
          >
            <span>线索{snapshot.clues.length > 0 ? ` ${snapshot.clues.length}` : ''}</span>
            {hasUnreadClues && (
              <span className="notify-dot" data-testid="clue-notify-dot" role="status" aria-label="有新线索" />
            )}
          </button>
          <button
            type="button"
            className={`btn btn-sm notify-anchor ${drawer ? 'selected-soft' : snapshot.mySubmission.status === 'draft' ? 'primary' : ''}`}
            aria-expanded={drawer}
            title={showSubmitNotify ? '线索已整理，可准备提交答案' : undefined}
            onClick={() => {
              if (submitSignalKey) setDismissedSubmitKey(submitSignalKey);
              toggleTray('submission');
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

      <div className="chat-stage">
        <div
          className="chat-scroll"
          ref={chatScrollRef}
          onScroll={handleChatScroll}
          onWheel={(event) => {
            if (event.deltaY < 0) clearProgrammaticScroll();
          }}
          onTouchStart={() => {
            if (programmaticScrollRef.current) clearProgrammaticScroll();
          }}
        >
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
              const effective = effectiveAnswers.get(event.questionId) ?? { answerType: event.answerType, text: event.text };
              const matchedFact = findMatchingFactClue(event, effective.text);
              const isFactPinnedByMe = Boolean(matchedFact?.pinnedBy?.includes(snapshot.meId));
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
                        matchedFact ? (
                          isFactPinnedByMe ? (
                            <button
                              type="button"
                              className="inline-action is-marked"
                              disabled
                            >
                              已固定线索
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="inline-action accent"
                              disabled={busy}
                              onClick={() => void run('clue:pin', { clueId: matchedFact.id, pinned: true })}
                            >
                              固定线索
                            </button>
                          )
                        ) : (
                          <button
                            type="button"
                            className="inline-action"
                            disabled={busy}
                            onClick={() => void addFact({ ...event, answerType: effective.answerType, text: effective.text })}
                          >
                            记为线索
                          </button>
                        )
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
              const levelMeta = HINT_LEVEL_META[event.level];
              return (
                <article className="msg-hint-card" key={event.id}>
                  <ClaudeMark size={18} color="#1F1E1D" label="主理人" />
                  <div className="msg-hint-body">
                    <div className="msg-hint-head">
                      <span className="msg-hint-label">L{event.level} · {levelMeta.name}</span>
                      {event.focusLabel && <span className="msg-hint-tag">{event.focusLabel}</span>}
                      {event.refQuestionId && typeof event.refQuestionNumber === 'number' && (
                        <button
                          type="button"
                          className="msg-ref-tag"
                          onClick={() => scrollToQuestion(event.refQuestionId!)}
                        >
                          关联 #Q{event.refQuestionNumber}
                        </button>
                      )}
                    </div>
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
          </div>
        </div>

        {!isAtBottom && (
          <div className="jump-latest-wrap">
            <button
              type="button"
              className={`jump-latest-btn ${unreadCount > 0 ? 'has-unread' : ''}`}
              onClick={() => scrollToBottom('smooth')}
            >
              <ArrowDownIcon />
              <span>检查最新消息</span>
              {unreadCount > 0 && (
                <span className="jump-latest-badge" aria-label={`${unreadCount} 条新消息`}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      <div className={`composer-region ${activeTray ? 'has-tray' : ''}`}>
        {snapshot.hintRequest && (
          <section className="hint-banner" aria-live="polite">
            {snapshot.hintRequest.status === 'generating' ? (
              <div className="hint-banner-copy">
                <span className="hint-banner-title">
                  <span className="hint-generating-dot" aria-hidden="true" />
                  主理人正在结合已公开问答整理 L{snapshot.hintRequest.level} · {HINT_LEVEL_META[snapshot.hintRequest.level].name} 提示…
                </span>
              </div>
            ) : (
              <>
                <div className="hint-banner-copy">
                  <span className="hint-banner-title">
                    {hintRequester?.nickname ?? '成员'} 请求 L{snapshot.hintRequest.level} · {HINT_LEVEL_META[snapshot.hintRequest.level].name}
                    {hintReqFocusLabel ? `（${hintReqFocusLabel}）` : ''}
                    {' · '}
                    {hintOnlineConfirmed}/{hintRequiredVotes} 人同意
                    {hintOnlineRejected > 0 ? ` · ${hintOnlineRejected} 人反对` : ''}
                  </span>
                  <small className="hint-banner-meta">
                    过半同意后由主理人结合已公开问答点拨 · 全员精准分 -{HINT_PRECISION_PENALTY}
                  </small>
                </div>
                <div className="hint-banner-actions">
                  {snapshot.hintRequest.requesterId !== me.id && (
                    <>
                      {hintRequestConfirmed.includes(me.id) ? (
                        <span className="hint-vote-pill">已同意</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm primary"
                          disabled={busy || !me.online}
                          onClick={() => void run('hint:confirm')}
                        >
                          确认提示
                        </button>
                      )}
                      {hintRequestRejected.includes(me.id) ? (
                        <span className="hint-vote-pill muted">已反对</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm ghost"
                          disabled={busy || !me.online}
                          onClick={() => void run('hint:reject')}
                        >
                          反对
                        </button>
                      )}
                    </>
                  )}
                  {(snapshot.hintRequest.requesterId === me.id || me.isHost) && (
                    <button
                      type="button"
                      className="btn btn-sm ghost"
                      disabled={busy}
                      onClick={() => void run('hint:cancel')}
                    >
                      取消
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        {revealRequest && (
          <section className="hint-banner reveal-banner" aria-live="polite">
            {isRevealing ? (
              <div className="hint-banner-copy">
                <span className="hint-banner-title">
                  <span className="hint-generating-dot" aria-hidden="true" />
                  揭晓投票已通过，正在评分并揭晓真相…
                </span>
              </div>
            ) : (
              <>
                <div className="hint-banner-copy">
                  <span className="hint-banner-title">
                    {revealRequester?.nickname ?? '成员'} 发起揭晓真相投票
                    {' · '}
                    {revealOnlineConfirmed}/{revealVoteRequired} 人同意
                    {revealOnlineRejected > 0 ? ` · ${revealOnlineRejected} 人反对` : ''}
                  </span>
                  <small className="hint-banner-meta">
                    超过半数在线成员同意后将立即揭晓真相（未提交成员记为缺交）
                  </small>
                </div>
                <div className="hint-banner-actions">
                  {revealRequest.requesterId !== me.id && (
                    <>
                      {revealRequestConfirmed.includes(me.id) ? (
                        <span className="hint-vote-pill">已同意</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm primary"
                          disabled={busy || !me.online}
                          onClick={() => void run('reveal:confirm')}
                        >
                          同意揭晓
                        </button>
                      )}
                      {revealRequestRejected.includes(me.id) ? (
                        <span className="hint-vote-pill muted">已反对</span>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-sm ghost"
                          disabled={busy || !me.online}
                          onClick={() => void run('reveal:reject')}
                        >
                          反对
                        </button>
                      )}
                    </>
                  )}
                  {(revealRequest.requesterId === me.id || me.isHost) && (
                    <button
                      type="button"
                      className="btn btn-sm ghost"
                      disabled={busy}
                      onClick={() => void run('reveal:cancel')}
                    >
                      取消
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        )}

        <div className="claude-composer">
          {hintPanelOpen && usedHints < 3 && !snapshot.hintRequest && (
            <div ref={hintPopoverRef} className="hint-popover" role="dialog" aria-label="发起提示">
              <div className="hint-popover-head">
                <strong>L{nextHintLevel} · {HINT_LEVEL_META[nextHintLevel].name}</strong>
                <span className="hint-cost-tag">精准分 -{HINT_PRECISION_PENALTY}</span>
              </div>
              <p className="hint-popover-desc">{HINT_LEVEL_META[nextHintLevel].desc}</p>
              <div className="hint-focus-group" role="group" aria-label="提示焦点">
                {HINT_FOCUS_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={`hint-focus-pill ${hintFocus === option.id ? 'active' : ''}`}
                    aria-pressed={hintFocus === option.id}
                    onClick={() => setHintFocus(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="hint-popover-actions">
                <button
                  type="button"
                  className="btn btn-sm ghost"
                  onClick={() => setHintPanelOpen(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-sm primary"
                  disabled={busy || !me.online}
                  onClick={() => {
                    void run('hint:request', { focus: hintFocus }).then((ok) => {
                      if (ok) {
                        setHintPanelOpen(false);
                        setHintFocus('auto');
                      }
                    });
                  }}
                >
                  {online.length <= 1 ? '获取提示' : '发起提示'}
                </button>
              </div>
            </div>
          )}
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
                ref={hintTriggerRef}
                type="button"
                className={`hint-chip-btn ${hintPanelOpen ? 'active' : ''}`}
                aria-expanded={hintPanelOpen}
                disabled={busy || usedHints >= 3 || Boolean(snapshot.hintRequest)}
                onClick={() => setHintPanelOpen((open) => !open)}
                title={usedHints >= 3 ? '提示已用完' : '选择提示焦点并发起提示'}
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
        <aside
          ref={trayRef}
          className="bottom-tray clue-drawer"
          style={trayHeight ? { height: `${trayHeight}px` } : undefined}
          role="region"
          aria-labelledby="clue-drawer-title"
        >
          <div
            className="bottom-tray-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动调整面板高度"
            title="拖动调整高度，双击恢复默认"
            onPointerDown={startTrayResize}
            onDoubleClick={() => setTrayHeight(null)}
          >
            <span className="bottom-tray-grip" />
          </div>
          <div className="bottom-tray-inner">
            <div className="bottom-tray-header">
              <div className="bottom-tray-title-group">
                <h2 id="clue-drawer-title">线索</h2>
                <span className="bottom-tray-meta">可边翻上方聊天记录边整理</span>
              </div>
              <div className="bottom-tray-header-actions">
                <button
                  type="button"
                  className="btn btn-sm ghost"
                  onClick={() => {
                    if (submitSignalKey) setDismissedSubmitKey(submitSignalKey);
                    setActiveTray('submission');
                  }}
                >
                  切到提交答案
                </button>
                <button ref={trayCloseRef} type="button" className="icon-btn" onClick={() => closeTray(true)} aria-label="关闭线索">
                  <CloseIcon />
                </button>
              </div>
            </div>

            <div className="clue-filter-bar">
              <div className="mode-switch clue-scope-switch" role="tablist" aria-label="线索范围">
                <button
                  type="button"
                  role="tab"
                  aria-selected={clueFilter === 'all'}
                  className={clueFilter === 'all' ? 'active' : ''}
                  onClick={() => setClueFilter('all')}
                >
                  全部 ({snapshot.clues.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={clueFilter === 'pinned'}
                  className={clueFilter === 'pinned' ? 'active' : ''}
                  onClick={() => setClueFilter('pinned')}
                >
                  我固定的 ({myPinnedCount})
                </button>
              </div>
            </div>

            <div className="clue-drawer-body">
              {clueFilter === 'all' && hintEvents.length > 0 && (
                <div className="clue-section">
                  <h3>主理人提示 ({hintEvents.length})</h3>
                  <div className="clue-list">
                    {hintEvents.map((hint) => (
                      <article className="clue-hint-card" key={hint.id}>
                        <div className="clue-item-head">
                          <span className="clue-kind hint">L{hint.level} · {HINT_LEVEL_META[hint.level].name}</span>
                          {hint.refQuestionId && typeof hint.refQuestionNumber === 'number' ? (
                            <small className="clue-source-meta">
                              {hint.focusLabel ? <span>{hint.focusLabel} · </span> : null}
                              <button
                                type="button"
                                className="clue-source-btn"
                                onClick={() => jumpToQuestionFromClue(hint.refQuestionId!)}
                                aria-label={`跳转到 #Q${hint.refQuestionNumber}`}
                              >
                                #Q{hint.refQuestionNumber}
                              </button>
                            </small>
                          ) : hint.focusLabel ? (
                            <small>{hint.focusLabel}</small>
                          ) : null}
                        </div>
                        <strong>{hint.text}</strong>
                      </article>
                    ))}
                  </div>
                </div>
              )}

              <div className="clue-section">
                <h3>已确认线索 ({visibleFactClues.length})</h3>
                {visibleFactClues.length === 0 ? (
                  <p className="empty-state">
                    {clueFilter === 'pinned'
                      ? '还没有固定线索，点击线索右上角「固定」即可收录到个人视图。'
                      : '在回复下点击「记为线索」收录已确认事实。'}
                  </p>
                ) : (
                  <div className="clue-list">
                    {visibleFactClues.map((clue) => {
                      const sourceQ = clue.sourceQuestionId
                        ? snapshot.timeline.find((event) => event.type === 'question' && event.questionId === clue.sourceQuestionId)
                        : undefined;
                      const creator = snapshot.players.find((player) => player.id === clue.creatorId);
                      const isPinned = Boolean(clue.pinnedBy?.includes(snapshot.meId));
                      return (
                        <article className={`clue-item${isPinned ? ' is-pinned' : ''}`} key={clue.id}>
                          <div className="clue-item-head">
                            <span className="clue-kind fact">已确认</span>
                            <div className="clue-item-head-right">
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
                              <button
                                type="button"
                                className={`clue-pin-btn${isPinned ? ' is-pinned' : ''}`}
                                aria-pressed={isPinned}
                                title={isPinned ? '取消固定' : '固定到个人视图'}
                                disabled={busy}
                                onClick={() => void run('clue:pin', { clueId: clue.id, pinned: !isPinned })}
                              >
                                {isPinned ? '已固定' : '固定'}
                              </button>
                            </div>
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
                <h3>假设 ({visibleHypothesisClues.length})</h3>
                {visibleHypothesisClues.length === 0 ? (
                  <p className="empty-state">
                    {clueFilter === 'pinned'
                      ? '还没有固定的假设，点击线索右上角「固定」即可收录到个人视图。'
                      : '暂无假设记录。'}
                  </p>
                ) : (
                  <div className="clue-list">
                    {visibleHypothesisClues.map((clue) => {
                      const creator = snapshot.players.find((player) => player.id === clue.creatorId);
                      const isPinned = Boolean(clue.pinnedBy?.includes(snapshot.meId));
                      return (
                        <article className={`clue-item${isPinned ? ' is-pinned' : ''}`} key={clue.id}>
                          <div className="clue-item-head">
                            <span className="clue-kind hypothesis">假设</span>
                            <div className="clue-item-head-right">
                              <small>{clue.category}</small>
                              <button
                                type="button"
                                className={`clue-pin-btn${isPinned ? ' is-pinned' : ''}`}
                                aria-pressed={isPinned}
                                title={isPinned ? '取消固定' : '固定到个人视图'}
                                disabled={busy}
                                onClick={() => void run('clue:pin', { clueId: clue.id, pinned: !isPinned })}
                              >
                                {isPinned ? '已固定' : '固定'}
                              </button>
                            </div>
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
                const trimmed = hypothesis.trim();
                if (!trimmed || busy) return;
                const normalized = normalizeClueTitle(trimmed);
                const existing = normalized
                  ? hypothesisClues.find((clue) => normalizeClueTitle(clue.title) === normalized)
                  : undefined;
                void run('clue:add', { kind: 'hypothesis', category, title: trimmed }).then((ok) => {
                  if (!ok) return;
                  setHypothesis('');
                  if (existing) {
                    const alreadyPinned = Boolean(existing.pinnedBy?.includes(snapshot.meId));
                    showHypothesisNotice(alreadyPinned ? '已有相同线索，已在你的固定列表中' : '已有相同线索，已为你固定');
                  } else {
                    clearHypothesisNotice();
                  }
                });
              }}
            >
              <input
                aria-label="记录新线索"
                value={hypothesis}
                maxLength={120}
                onChange={(event) => {
                  setHypothesis(event.target.value);
                  if (hypothesisNotice) clearHypothesisNotice();
                }}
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
              {hypothesisNotice && (
                <p className="hypothesis-notice" role="status" aria-live="polite">{hypothesisNotice}</p>
              )}
            </form>
          </div>
        </aside>
      )}

      {drawer && (
        <aside
          ref={trayRef}
          className="bottom-tray submission-drawer"
          style={trayHeight ? { height: `${trayHeight}px` } : undefined}
          role="region"
          aria-labelledby="submission-title"
        >
          <div
            className="bottom-tray-handle"
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动调整面板高度"
            title="拖动调整高度，双击恢复默认"
            onPointerDown={startTrayResize}
            onDoubleClick={() => setTrayHeight(null)}
          >
            <span className="bottom-tray-grip" />
          </div>
          <div className="bottom-tray-inner">
            <div className="bottom-tray-header">
              <div className="bottom-tray-title-group">
                <h2 id="submission-title">提交答案</h2>
                <span className="bottom-tray-meta">提交前仅自己可见 · 提交次数越少，精准分越高</span>
              </div>
              <div className="bottom-tray-header-actions">
                <button
                  type="button"
                  className="btn btn-sm ghost"
                  onClick={() => {
                    setSeenClueIds(new Set(snapshot.clues.map((clue) => clue.id)));
                    setActiveTray('clue');
                  }}
                >
                  看线索{snapshot.clues.length > 0 ? ` ${snapshot.clues.length}` : ''}
                </button>
                <button ref={trayCloseRef} type="button" className="icon-btn" onClick={() => closeTray(true)} aria-label="关闭提交答案">
                  <CloseIcon />
                </button>
              </div>
            </div>

            <div className="submission-tray-body">
              <div className="submission-editor-col">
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
                        disabled={busy || isRevealing || !answerText.trim()}
                        title={isRevealing ? '正在评分并揭晓真相，无法修改答案' : undefined}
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
                    {isRevealing && (
                      <span className="drawer-subtitle reveal-lock-note">正在评分并揭晓真相，无法修改答案</span>
                    )}
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || isRevealing || !answerText.trim()}
                      title={isRevealing ? '正在评分并揭晓真相，无法修改答案' : undefined}
                      onClick={() => setConfirmSubmit(true)}
                    >
                      {isSubmitted ? '重新提交' : '提交答案'}
                    </button>
                  </div>
                )}
              </div>

              <div className="submission-progress">
                <h3>提交进度</h3>
                <p className="drawer-subtitle submission-progress-meta">
                  已提交 {onlineLockedCount}/{onlineCount} 人 · 需超过半数（{revealRequiredVotes} 人）房主可直接揭晓
                </p>
                <div className="submission-progress-list">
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
                </div>
                <div className="submission-reveal-foot">
                  {canTriggerReveal && !me.isHost && !hostOnline && (
                    <p className="drawer-subtitle reveal-hint">房主当前离线，在线成员可代为揭晓真相</p>
                  )}
                  {canTriggerReveal && (
                    <button
                      type="button"
                      className="btn primary full"
                      disabled={busy || revealing || isRevealing || !canHostReveal}
                      title={
                        isRevealing
                          ? '正在评分并揭晓真相'
                          : canHostReveal
                            ? ''
                            : `需超过半数（${revealRequiredVotes} 人）在线成员提交答案，或全员完成提交/跳过`
                      }
                      onClick={() => {
                        setRevealing(true);
                        void run('result:reveal').finally(() => setRevealing(false));
                      }}
                    >
                      {revealing || isRevealing ? '正在评分并揭晓…' : '揭晓真相'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm submission-vote-btn full"
                    disabled={busy || revealing || !me.online || Boolean(revealRequest)}
                    title={
                      revealRequest
                        ? (isRevealing ? '正在评分并揭晓真相' : '当前已有进行中的揭晓投票')
                        : '发起投票，超过半数在线成员同意后立即揭晓真相'
                    }
                    onClick={() => void run('reveal:request')}
                  >
                    {revealRequest
                      ? (isRevealing ? '正在评分并揭晓…' : '揭晓投票进行中')
                      : '发起揭晓投票'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
