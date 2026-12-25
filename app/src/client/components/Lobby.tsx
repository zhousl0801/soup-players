import { useMemo, useState } from 'react';
import type { RoomSnapshot } from '../../shared/contracts';
import { useCommands } from '../command-context';
import { MemberAvatar } from './Claude';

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
  const me = snapshot.players.find((player) => player.id === snapshot.meId);
  const online = snapshot.players.filter((player) => player.online);
  const canStart = online.length >= 2;
  const myCandidate = snapshot.candidates.find((candidate) => candidate.nominatorIds.includes(me?.id ?? ''));
  const myVote = me ? snapshot.votes[me.id] : undefined;
  const hasScores = Object.values(snapshot.roomScores).some((score) => score > 0);

  const visibleStories = useMemo(() => {
    if (snapshot.lobbyStage === 'vote') {
      return snapshot.candidates
        .map((candidate) => snapshot.stories.find((story) => story.storyId === candidate.storyId))
        .filter((story): story is NonNullable<typeof story> => Boolean(story));
    }
    const keyword = query.trim().toLowerCase();
    if (!keyword) return snapshot.stories;
    return snapshot.stories.filter((story) => (
      story.title.toLowerCase().includes(keyword)
      || story.theme.toLowerCase().includes(keyword)
      || story.difficulty.toLowerCase().includes(keyword)
      || story.noodle.toLowerCase().includes(keyword)
    ));
  }, [snapshot.lobbyStage, snapshot.stories, snapshot.candidates, query]);

  if (!me) return null;

  return (
    <main className="lobby-canvas">
      <div className="lobby-container">
        <header className="lobby-header">
          <div>
            <h1>{snapshot.lobbyStage === 'nominate' ? '选择话题' : '话题投票'}</h1>
            <p className="lobby-subtitle">
              {snapshot.lobbyStage === 'nominate'
                ? (!canStart ? '等待至少 2 人在线后开始' : `${snapshot.stories.length} 个话题可选`)
                : '仅展示已推荐的话题，可改投或弃权'}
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
          <div className="topic-search">
            <SearchIcon />
            <input
              type="search"
              aria-label="搜索话题"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题、分类或摘要…"
            />
          </div>
        )}

        <div className="topic-list">
          {visibleStories.length === 0 && (
            <p className="empty-state">
              {snapshot.lobbyStage === 'vote' ? '暂无已推荐话题，房主点击「开始」将随机选题。' : '没有找到匹配的话题。'}
            </p>
          )}
          {visibleStories.map((story) => {
            const candidate = snapshot.candidates.find((item) => item.storyId === story.storyId);
            const nominated = myCandidate?.storyId === story.storyId;
            const voteCount = Object.values(snapshot.votes).filter((vote) => vote === story.storyId).length;
            const nominatorNames = candidate?.nominatorIds
              .map((id) => snapshot.players.find((player) => player.id === id)?.nickname)
              .filter(Boolean)
              .join('、');
            return (
              <article className="topic-card" key={story.storyId}>
                <div className="topic-card-body">
                  <div className="topic-card-head">
                    <h2>{story.title}</h2>
                    <span className="topic-meta">{story.difficulty} · {story.theme}</span>
                  </div>
                  <p className="topic-summary">{story.noodle}</p>
                  {nominatorNames && <div className="topic-nominators">推荐：{nominatorNames}</div>}
                </div>
                <div className="topic-card-actions">
                  {snapshot.lobbyStage === 'nominate' ? (
                    <>
                      <button
                        type="button"
                        className={`btn btn-sm ${nominated ? 'selected-soft' : 'ghost'}`}
                        disabled={busy}
                        onClick={() => void run('lobby:nominate', { storyId: nominated ? null : story.storyId })}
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

        {hasScores && (
          <details className="disclosure-card lobby-scores">
            <summary>房间累计积分</summary>
            <div className="disclosure-content">
              {snapshot.players.map((player) => (
                <div className="standing-row" key={player.id}>
                  <span className="standing-player">
                    <MemberAvatar name={player.nickname} color={player.color} online={player.online} size="sm" />
                    <span>{player.nickname}</span>
                  </span>
                  <strong>{snapshot.roomScores[player.id] ?? 0} 分</strong>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </main>
  );
}
