import { useEffect, useMemo, useRef, useState } from 'react';
import type { RoomSnapshot } from '../../shared/contracts';
import { useCommands } from '../command-context';

const CANONICAL_DIFFICULTIES = ['新手', '进阶', '困难'] as const;

function SearchIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="20" y1="20" x2="16.65" y2="16.65" />
    </svg>
  );
}

export function Lobby({ snapshot }: { snapshot: RoomSnapshot }) {
  const { run, busy } = useCommands();
  const [query, setQuery] = useState('');
  const [difficulty, setDifficulty] = useState<string>('全部');
  const [theme, setTheme] = useState<string>('全部');
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const [recommendNotice, setRecommendNotice] = useState<string | null>(null);
  const confirmRef = useRef<HTMLElement>(null);
  const listTopRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const recommendTimerRef = useRef<number | null>(null);
  const me = snapshot.players.find((player) => player.id === snapshot.meId);

  useEffect(() => {
    if (confirmDissolve) {
      confirmRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [confirmDissolve]);

  useEffect(() => {
    if (!me?.isHost && confirmDissolve) {
      setConfirmDissolve(false);
    }
  }, [me?.isHost, confirmDissolve]);

  useEffect(() => {
    return () => {
      if (recommendTimerRef.current) window.clearTimeout(recommendTimerRef.current);
    };
  }, []);
  const online = snapshot.players.filter((player) => player.online);
  const canStart = online.length >= 2;
  const myCandidate = snapshot.candidates.find((candidate) => candidate.nominatorIds.includes(me?.id ?? ''));
  const myVote = me ? snapshot.votes[me.id] : undefined;

  const storyOrder = useMemo(
    () => new Map(snapshot.stories.map((story, index) => [story.storyId, index])),
    [snapshot.stories],
  );

  const candidateById = useMemo(
    () => new Map(snapshot.candidates.map((candidate) => [candidate.storyId, candidate])),
    [snapshot.candidates],
  );

  const voteCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const votedId of Object.values(snapshot.votes)) {
      if (votedId === 'abstain') continue;
      counts.set(votedId, (counts.get(votedId) ?? 0) + 1);
    }
    return counts;
  }, [snapshot.votes]);

  const searchMatchedStories = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return snapshot.stories;
    return snapshot.stories.filter((story) => (
      story.title.toLowerCase().includes(keyword)
      || story.theme.toLowerCase().includes(keyword)
      || story.difficulty.toLowerCase().includes(keyword)
      || story.noodle.toLowerCase().includes(keyword)
    ));
  }, [snapshot.stories, query]);

  const difficultyOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const story of searchMatchedStories) {
      counts.set(story.difficulty, (counts.get(story.difficulty) ?? 0) + 1);
    }
    const extraDiffs = Array.from(new Set(snapshot.stories.map((story) => story.difficulty)))
      .filter((item) => !CANONICAL_DIFFICULTIES.includes(item as (typeof CANONICAL_DIFFICULTIES)[number]));
    const keys = [...CANONICAL_DIFFICULTIES, ...extraDiffs];
    return [
      { value: '全部', count: searchMatchedStories.length },
      ...keys.map((value) => ({ value, count: counts.get(value) ?? 0 })),
    ];
  }, [searchMatchedStories, snapshot.stories]);

  const storiesInDifficulty = useMemo(() => (
    difficulty === '全部'
      ? searchMatchedStories
      : searchMatchedStories.filter((story) => story.difficulty === difficulty)
  ), [searchMatchedStories, difficulty]);

  const themeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const story of storiesInDifficulty) {
      counts.set(story.theme, (counts.get(story.theme) ?? 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => (
      b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')
    ));
    return [
      { value: '全部', count: storiesInDifficulty.length },
      ...sorted.map(([value, count]) => ({ value, count })),
    ];
  }, [storiesInDifficulty]);

  const effectiveTheme = theme === '全部' || themeOptions.some((item) => item.value === theme) ? theme : '全部';

  const visibleStories = useMemo(() => {
    if (snapshot.lobbyStage === 'vote') {
      return snapshot.candidates
        .map((candidate) => snapshot.stories.find((story) => story.storyId === candidate.storyId))
        .filter((story): story is NonNullable<typeof story> => Boolean(story))
        .sort((a, b) => {
          const voteDiff = (voteCounts.get(b.storyId) ?? 0) - (voteCounts.get(a.storyId) ?? 0);
          if (voteDiff !== 0) return voteDiff;
          const nomDiff = (candidateById.get(b.storyId)?.nominatorIds.length ?? 0) - (candidateById.get(a.storyId)?.nominatorIds.length ?? 0);
          if (nomDiff !== 0) return nomDiff;
          return (storyOrder.get(a.storyId) ?? 0) - (storyOrder.get(b.storyId) ?? 0);
        });
    }
    const filtered = effectiveTheme === '全部'
      ? storiesInDifficulty
      : storiesInDifficulty.filter((story) => story.theme === effectiveTheme);
    return filtered.slice().sort((a, b) => {
      const nomDiff = (candidateById.get(b.storyId)?.nominatorIds.length ?? 0) - (candidateById.get(a.storyId)?.nominatorIds.length ?? 0);
      if (nomDiff !== 0) return nomDiff;
      return (storyOrder.get(a.storyId) ?? 0) - (storyOrder.get(b.storyId) ?? 0);
    });
  }, [snapshot.lobbyStage, snapshot.stories, snapshot.candidates, storiesInDifficulty, effectiveTheme, candidateById, voteCounts, storyOrder]);

  const topVoteCount = useMemo(() => {
    if (snapshot.lobbyStage !== 'vote') return 0;
    return snapshot.candidates.reduce((max, candidate) => Math.max(max, voteCounts.get(candidate.storyId) ?? 0), 0);
  }, [snapshot.lobbyStage, snapshot.candidates, voteCounts]);

  function selectDifficulty(nextDifficulty: string): void {
    setDifficulty(nextDifficulty);
    if (theme === '全部') return;
    const exists = searchMatchedStories.some(
      (story) => (nextDifficulty === '全部' || story.difficulty === nextDifficulty) && story.theme === theme,
    );
    if (!exists) setTheme('全部');
  }

  function clearRecommendNotice(): void {
    if (recommendTimerRef.current) {
      window.clearTimeout(recommendTimerRef.current);
      recommendTimerRef.current = null;
    }
    setRecommendNotice(null);
  }

  async function toggleRecommend(storyId: string, title: string, currentlyNominated: boolean): Promise<void> {
    const ok = await run('lobby:nominate', { storyId: currentlyNominated ? null : storyId });
    if (!ok) return;
    if (currentlyNominated) {
      clearRecommendNotice();
      return;
    }
    setRecommendNotice(`已推荐《${title}》，已置顶显示`);
    if (recommendTimerRef.current) window.clearTimeout(recommendTimerRef.current);
    recommendTimerRef.current = window.setTimeout(() => {
      setRecommendNotice(null);
      recommendTimerRef.current = null;
    }, 3000);
  }

  if (!me) return null;

  return (
    <main className="lobby-canvas">
      <div className="lobby-container">
        <header className="lobby-header">
          <div>
            <h1>{snapshot.lobbyStage === 'nominate' ? '选择话题' : '话题投票'}</h1>
            <p className="lobby-subtitle">
              {snapshot.lobbyStage === 'nominate'
                ? (!canStart ? '等待至少 2 人在线后开始' : `共 ${snapshot.stories.length} 个话题，推荐最多排在最前`)
                : '仅展示已推荐的话题，票数最多排在最前，可改投或弃权'}
            </p>
          </div>
          <div className="lobby-header-actions">
            {snapshot.lobbyStage === 'nominate' ? (
              me.isHost ? (
                <>
                  <button
                    type="button"
                    className="btn ghost"
                    disabled={busy || !canStart}
                    onClick={() => void run('lobby:start-vote')}
                  >
                    发起投票
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || !canStart}
                    onClick={() => void run('lobby:start-game')}
                  >
                    随机开始
                  </button>
                </>
              ) : (
                <span className="muted-label">等待房主开始</span>
              )
            ) : (
              <>
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy}
                  onClick={() => void run('lobby:vote', { storyId: 'abstain' })}
                >
                  {myVote === 'abstain' ? '已弃权' : '弃权'}
                </button>
                {me.isHost && (
                  <>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void run('lobby:back-nominate')}
                    >
                      返回选题
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || !canStart}
                      onClick={() => void run('lobby:start-game')}
                    >
                      开始
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </header>

        {snapshot.lobbyStage === 'nominate' && (
          <section className="topic-controls" aria-label="话题搜索与筛选">
            <div className="topic-search">
              <SearchIcon />
              <input
                ref={searchInputRef}
                type="search"
                aria-label="搜索话题"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索标题、分类或摘要…"
              />
              {query && (
                <button
                  type="button"
                  className="topic-search-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div className="topic-filter-bar">
              <div className="topic-filter-row" role="group" aria-label="按难度筛选">
                <span className="topic-filter-label">难度</span>
                <div className="topic-filter-pills">
                  {difficultyOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={`filter-pill ${difficulty === option.value ? 'active' : ''}`}
                      aria-pressed={difficulty === option.value}
                      onClick={() => selectDifficulty(option.value)}
                    >
                      <span>{option.value}</span>
                      <span className="filter-pill-count">{option.count}</span>
                    </button>
                  ))}
                </div>
              </div>

              {themeOptions.length > 1 && (
                <div className="topic-filter-row is-secondary" role="group" aria-label="按分类筛选">
                  <span className="topic-filter-label">分类</span>
                  <div className="topic-filter-pills">
                    {themeOptions.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={`filter-pill secondary ${effectiveTheme === option.value ? 'active' : ''}`}
                        aria-pressed={effectiveTheme === option.value}
                        onClick={() => setTheme(option.value)}
                      >
                        <span>{option.value}</span>
                        <span className="filter-pill-count">{option.count}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <div ref={listTopRef} className="topic-grid">
          {visibleStories.length === 0 && (
            <div className="topic-empty">
              <p className="empty-state">
                {snapshot.lobbyStage === 'vote' ? '暂无已推荐话题，房主点击「开始」将随机选题。' : '没有找到匹配的话题。'}
              </p>
              {snapshot.lobbyStage === 'nominate' && (query || difficulty !== '全部' || theme !== '全部') && (
                <button
                  type="button"
                  className="btn btn-sm ghost"
                  onClick={() => {
                    setQuery('');
                    setDifficulty('全部');
                    setTheme('全部');
                  }}
                >
                  重置筛选
                </button>
              )}
            </div>
          )}
          {visibleStories.map((story) => {
            const candidate = candidateById.get(story.storyId);
            const nominatorCount = candidate?.nominatorIds.length ?? 0;
            const nominated = myCandidate?.storyId === story.storyId;
            const voteCount = voteCounts.get(story.storyId) ?? 0;
            const isTopVoted = snapshot.lobbyStage === 'vote' && topVoteCount > 0 && voteCount === topVoteCount;
            const nominatorNames = candidate?.nominatorIds
              .map((id) => snapshot.players.find((player) => player.id === id)?.nickname)
              .filter(Boolean)
              .join('、');
            return (
              <article
                className={`topic-card ${snapshot.lobbyStage === 'nominate' && nominatorCount > 0 ? 'is-recommended' : ''} ${isTopVoted ? 'is-top-voted' : ''}`}
                key={story.storyId}
              >
                <div className="topic-card-body">
                  <div className="topic-card-head">
                    <h2>{story.title}</h2>
                    {nominatorCount > 0 && (
                      <span className="topic-rec-badge">{nominatorCount} 人推荐</span>
                    )}
                  </div>
                  <div className="topic-card-meta-row">
                    <span className="topic-meta">{story.difficulty} · {story.theme}</span>
                    {snapshot.playedStoryIds.includes(story.storyId) && <span className="topic-played-badge">已玩过</span>}
                    {isTopVoted && <span className="topic-lead-badge">领先</span>}
                  </div>
                  <p className="topic-summary">{story.noodle}</p>
                  {nominatorNames && <div className="topic-nominators">推荐：{nominatorNames}</div>}
                </div>
                <div className={`topic-card-actions ${snapshot.lobbyStage === 'vote' ? 'is-vote' : ''}`}>
                  {snapshot.lobbyStage === 'nominate' ? (
                    <>
                      <button
                        type="button"
                        className={`btn btn-sm ${nominated ? 'selected-soft' : 'ghost'}`}
                        disabled={busy}
                        onClick={() => void toggleRecommend(story.storyId, story.title, nominated)}
                      >
                        {nominated ? '已推荐' : '推荐'}
                      </button>
                      {me.isHost && (
                        <button
                          type="button"
                          className="btn btn-sm primary"
                          disabled={busy || !canStart}
                          onClick={() => void run('lobby:start-game', { storyId: story.storyId })}
                        >
                          开始
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="vote-count">{voteCount} 票</span>
                      <button
                        type="button"
                        className={`btn btn-sm ${myVote === story.storyId ? 'selected-soft' : 'primary'}`}
                        disabled={busy}
                        onClick={() => void run('lobby:vote', { storyId: story.storyId })}
                      >
                        {myVote === story.storyId ? '已投' : '投票'}
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>

        {me.isHost && (
          <div className="lobby-footer-actions">
            {!confirmDissolve && (
              <button
                type="button"
                className="btn btn-sm danger ghost"
                disabled={busy}
                onClick={() => setConfirmDissolve(true)}
              >
                解散房间
              </button>
            )}
            {confirmDissolve && (
              <section ref={confirmRef} className="danger-confirm" role="alert">
                <div>
                  <strong>确定解散房间？</strong>
                  <p>所有成员将无法继续，本房间累计积分会被清空且无法撤销。</p>
                </div>
                <div className="danger-confirm-actions">
                  <button type="button" className="btn btn-sm" onClick={() => setConfirmDissolve(false)}>取消</button>
                  <button type="button" className="btn btn-sm danger-solid" disabled={busy} onClick={() => void run('room:dissolve')}>确认解散并清空积分</button>
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      {recommendNotice && (
        <div className="lobby-notice" role="status" aria-live="polite">
          <span>{recommendNotice}</span>
          <button
            type="button"
            className="lobby-notice-action"
            onClick={() => {
              listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              clearRecommendNotice();
            }}
          >
            回到顶部
          </button>
          <button
            type="button"
            className="lobby-notice-close"
            aria-label="关闭推荐提示"
            onClick={clearRecommendNotice}
          >
            ×
          </button>
        </div>
      )}
    </main>
  );
}
