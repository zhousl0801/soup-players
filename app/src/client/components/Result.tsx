import { useEffect, useRef, useState } from 'react';
import type { FinalDraft, RoomSnapshot, RubricResultItem } from '../../shared/contracts';
import { useCommands } from '../command-context';
import { ClaudeMark, MemberAvatar } from './Claude';

function draftText(draft: FinalDraft | null): string {
  if (!draft) return '';
  return [draft.event, draft.people, draft.motive, draft.twist].filter(Boolean).join('；');
}

function rubricLabel(item: RubricResultItem): string {
  if (item.label?.trim()) return item.label.trim();
  if (item.reverse) return '核心反转';
  if (item.kind === 'causal' && item.core) return '核心因果';
  if (item.kind === 'causal') return '因果要点';
  return '事实要点';
}

export function Result({ snapshot, onLeave }: { snapshot: RoomSnapshot; onLeave: () => void }) {
  const { run, busy } = useCommands();
  const [confirmDissolve, setConfirmDissolve] = useState(false);
  const confirmRef = useRef<HTMLElement>(null);
  const me = snapshot.players.find((player) => player.id === snapshot.meId);
  const result = snapshot.result;

  useEffect(() => {
    if (confirmDissolve) {
      confirmRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [confirmDissolve]);

  if (!result) return null;

  const winners = result.winnerIds ?? [];
  const winnerNames = winners
    .map((id) => snapshot.players.find((player) => player.id === id)?.nickname)
    .filter(Boolean)
    .join('、');
  const attemptsOf = (submitCount?: number) => (
    typeof submitCount === 'number' && submitCount > 0 ? submitCount : Number.MAX_SAFE_INTEGER
  );
  const sortedRows = (result.rows ?? []).slice().sort((a, b) => (
    b.score - a.score
    || b.coreCausal - a.coreCausal
    || b.reverse - a.reverse
    || attemptsOf(a.submitCount) - attemptsOf(b.submitCount)
    || a.playerId.localeCompare(b.playerId)
  ));
  const rowRanks = sortedRows.reduce<number[]>((acc, row, index) => {
    if (index === 0) {
      acc.push(1);
      return acc;
    }
    const prev = sortedRows[index - 1]!;
    const tied = row.score === prev.score
      && row.coreCausal === prev.coreCausal
      && row.reverse === prev.reverse
      && attemptsOf(row.submitCount) === attemptsOf(prev.submitCount);
    acc.push(tied ? acc[index - 1]! : index + 1);
    return acc;
  }, []);
  const hostOnline = snapshot.players.some((player) => player.isHost && player.online);
  const canStartAgain = Boolean(me?.isHost || !hostOnline);
  const topScore = sortedRows.find((row) => winners.includes(row.playerId))?.score;
  const isLegacyIncomplete = result.stage !== 'scores';

  return (
    <main className="result-canvas">
      <div className="result-container">
        <header className="result-header">
          <ClaudeMark size={28} color="#1F1E1D" label="主理人" />
          <h1>真相揭晓</h1>
          {!isLegacyIncomplete && (
            <p className="result-summary">
              {winnerNames ? `最接近真相：${winnerNames}${typeof topScore === 'number' ? `（${topScore} 分）` : ''}` : '本轮无优胜者'}
            </p>
          )}
        </header>

        {result.answer ? (
          <section className="truth-card">
            <p>{result.answer}</p>
          </section>
        ) : (
          <section className="truth-card">
            <p>{result.intro}</p>
          </section>
        )}

        {isLegacyIncomplete && (
          <div className="legacy-advance">
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run('result:advance')}>
              查看完整结果
            </button>
          </div>
        )}

        {!isLegacyIncomplete && (
          <div className="result-details-stack">
            {result.path && result.path.length > 0 && (
              <details className="disclosure-card">
                <summary>关键推理路径</summary>
                <div className="disclosure-content">
                  <ol className="reasoning-list">
                    {result.path.map((item) => <li key={item}>{item}</li>)}
                  </ol>
                </div>
              </details>
            )}

            <details className="disclosure-card">
              <summary>逐人提交与评分明细</summary>
              <div className="disclosure-content result-rows">
                {sortedRows.map((row, index) => {
                  const player = snapshot.players.find((item) => item.id === row.playerId);
                  const isWinner = winners.includes(row.playerId);
                  return (
                    <article className={`score-row-card ${isWinner ? 'winner' : ''}`} key={row.playerId}>
                      <div className="score-row-head">
                        <span className="standing-player">
                          <span className={`rank-badge ${isWinner ? 'is-winner' : ''}`}>#{rowRanks[index]}</span>
                          <MemberAvatar name={player?.nickname ?? '?'} color={player?.color ?? 'c1'} size="sm" />
                          <strong>{player?.nickname ?? '成员'}</strong>
                          {isWinner && <span className="winner-badge">最佳</span>}
                        </span>
                        <span className="score-value">{row.score} 分</span>
                      </div>
                      <p className="score-meta">
                        {row.status === 'locked' && typeof row.contentScore === 'number' && typeof row.precisionScore === 'number' && typeof row.submitCount === 'number'
                          ? `内容 ${row.contentScore} 分 · 提交 ${row.submitCount} 次 · 精准分 ${row.precisionScore} · 核心因果 ${Math.round(row.coreCausal * 100)}% · 关键反转 ${Math.round(row.reverse * 100)}%`
                          : `核心因果 ${Math.round(row.coreCausal * 100)}% · 关键反转 ${Math.round(row.reverse * 100)}% · ${row.status === 'locked' ? '已提交' : row.status === 'skip' ? '已跳过' : '缺交'}`}
                      </p>
                      {row.feedback?.trim() && <p className="score-feedback">{row.feedback.trim()}</p>}
                      {row.draft && <p className="submission-text">{draftText(row.draft)}</p>}
                      <div className="rubric-items">
                        {row.items.map((item) => (
                          <span className={item.matched ? 'matched' : ''} key={item.id}>
                            {item.matched ? '✓' : '·'} {rubricLabel(item)} · 权重 {item.weight}
                          </span>
                        ))}
                      </div>
                    </article>
                  );
                })}
              </div>
            </details>

            <details className="disclosure-card">
              <summary>房间累计积分</summary>
              <div className="disclosure-content">
                {snapshot.players.map((player) => (
                  <div className="standing-row" key={player.id}>
                    <span className="standing-player">
                      <MemberAvatar name={player.nickname} color={player.color} online={player.online} size="sm" />
                      <span>{player.nickname}</span>
                    </span>
                    <strong>{snapshot.roomScores[player.id] ?? 0} 分{winners.includes(player.id) ? '（本轮 +1）' : ''}</strong>
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}

        <div className="result-actions">
          {canStartAgain && !isLegacyIncomplete && (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void run('room:again')}>再来一局</button>
          )}
          <button type="button" className="btn" onClick={onLeave}>离开会话</button>
          {me?.isHost && !confirmDissolve && (
            <button type="button" className="btn danger ghost" disabled={busy} onClick={() => setConfirmDissolve(true)}>解散房间</button>
          )}
        </div>

        {confirmDissolve && me?.isHost && (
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
    </main>
  );
}
