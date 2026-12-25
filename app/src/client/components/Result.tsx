import { useEffect, useRef, useState } from 'react';
import {
  HINT_PRECISION_PENALTY,
  type FinalDraft,
  type ResultAwardId,
  type RoomSnapshot,
  type RubricMatchStatus,
  type RubricResultItem,
} from '../../shared/contracts';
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

function resolveMatchStatus(item: RubricResultItem): RubricMatchStatus {
  if (item.matchStatus) return item.matchStatus;
  return item.matched ? 'full' : 'miss';
}

const AWARD_TONE: Record<ResultAwardId, string> = {
  best_deduction: 'award-best',
  icebreaker: 'award-icebreaker',
  sharp_insight: 'award-sharp',
  clue_hunter: 'award-clue',
};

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
  const questionMarkOf = (questionsAtSubmit?: number) => (
    typeof questionsAtSubmit === 'number' ? questionsAtSubmit : Number.MAX_SAFE_INTEGER
  );
  const sortedRows = (result.rows ?? []).slice().sort((a, b) => (
    b.score - a.score
    || b.coreCausal - a.coreCausal
    || b.reverse - a.reverse
    || attemptsOf(a.submitCount) - attemptsOf(b.submitCount)
    || questionMarkOf(a.questionsAtSubmit) - questionMarkOf(b.questionsAtSubmit)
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
      && attemptsOf(row.submitCount) === attemptsOf(prev.submitCount)
      && questionMarkOf(row.questionsAtSubmit) === questionMarkOf(prev.questionsAtSubmit);
    acc.push(tied ? acc[index - 1]! : index + 1);
    return acc;
  }, []);
  const hostOnline = snapshot.players.some((player) => player.isHost && player.online);
  const canStartAgain = Boolean(me?.isHost || !hostOnline);
  const topScore = sortedRows.find((row) => winners.includes(row.playerId))?.score;
  const isLegacyIncomplete = result.stage !== 'scores';
  const usedHintCount = typeof result.hintCount === 'number'
    ? result.hintCount
    : snapshot.timeline.filter((event) => event.type === 'hint').length;
  const awards = result.awards ?? [];
  const keyMoments = result.keyMoments ?? [];

  return (
    <main className="result-canvas">
      <div className="result-container">
        <header className="result-header">
          <ClaudeMark size={28} color="#1F1E1D" label="主理人" />
          <h1>真相揭晓</h1>
          {!isLegacyIncomplete && (
            <>
              <p className="result-summary">
                {winnerNames ? `最接近真相：${winnerNames}${typeof topScore === 'number' ? `（${topScore} 分）` : ''}` : '本轮无优胜者'}
              </p>
              {result.roundSummary && <p className="result-round-summary">{result.roundSummary}</p>}
              <div className="result-hint-row">
                <span className={`result-hint-pill ${usedHintCount === 0 ? 'is-pure' : ''}`}>
                  {usedHintCount === 0
                    ? '0 提示纯推理通关'
                    : `本局使用 ${usedHintCount} 次提示 · 每次提示精准分 -${HINT_PRECISION_PENALTY}`}
                </span>
                {typeof result.totalQuestions === 'number' && result.totalQuestions > 0 && (
                  <span className="result-hint-pill neutral">共提问 {result.totalQuestions} 轮</span>
                )}
              </div>
            </>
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

        {!isLegacyIncomplete && awards.length > 0 && (
          <section className="result-awards-section" aria-label="本局高光称号">
            <div className="result-awards-grid">
              {awards.map((award) => {
                const holder = snapshot.players.find((player) => player.id === award.playerId);
                return (
                  <article className={`award-card ${AWARD_TONE[award.id]}`} key={`${award.id}-${award.playerId}`}>
                    <div className="award-card-head">
                      <span className="award-title">{award.title}</span>
                      <span className="award-holder">
                        <MemberAvatar name={holder?.nickname ?? '?'} color={holder?.color ?? 'c1'} size="sm" />
                        <strong>{holder?.nickname ?? '成员'}</strong>
                      </span>
                    </div>
                    <p className="award-detail">{award.detail}</p>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {!isLegacyIncomplete && (
          <div className="result-details-stack">
            {((result.path && result.path.length > 0) || keyMoments.length > 0) && (
              <details className="disclosure-card">
                <summary>关键推理路径{keyMoments.length > 0 ? `与破局回放（${keyMoments.length} 处）` : ''}</summary>
                <div className="disclosure-content reasoning-panel">
                  {result.path && result.path.length > 0 && (
                    <ol className="reasoning-list">
                      {result.path.map((item) => <li key={item}>{item}</li>)}
                    </ol>
                  )}
                  {keyMoments.length > 0 && (
                    <div className="key-moments-block">
                      <h3>本局关键破局时刻</h3>
                      <div className="key-moments-list">
                        {keyMoments.map((moment) => {
                          const actor = snapshot.players.find((player) => player.id === moment.actorId);
                          return (
                            <div className="key-moment-row" key={`${moment.questionId}-${moment.factStatement}`}>
                              <span className="key-moment-qnum">#Q{moment.questionNumber}</span>
                              <div className="key-moment-body">
                                <span className="key-moment-ask">
                                  <strong>{actor?.nickname ?? '成员'}</strong>：{moment.questionText}
                                </span>
                                <small className="key-moment-fact">首次撬开：{moment.factStatement}</small>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </details>
            )}

            <details className="disclosure-card" open>
              <summary>逐人提交与评分明细</summary>
              <div className="disclosure-content result-rows">
                {sortedRows.map((row, index) => {
                  const player = snapshot.players.find((item) => item.id === row.playerId);
                  const isWinner = winners.includes(row.playerId);
                  const contribution = row.contribution;
                  return (
                    <article className={`score-row-card ${isWinner ? 'winner' : ''}`} key={row.playerId}>
                      <div className="score-row-head">
                        <span className="standing-player">
                          <span className={`rank-badge ${isWinner ? 'is-winner' : ''}`}>#{rowRanks[index]}</span>
                          <MemberAvatar name={player?.nickname ?? '?'} color={player?.color ?? 'c1'} size="sm" />
                          <strong>{player?.nickname ?? '成员'}</strong>
                          {isWinner && <span className="winner-badge">最佳</span>}
                          {typeof row.earlyBonus === 'number' && row.earlyBonus > 0 && (
                            <span className="bonus-badge">先手 +{row.earlyBonus}</span>
                          )}
                        </span>
                        <span className="score-value">{row.score} 分</span>
                      </div>
                      <p className="score-meta">
                        {row.status === 'locked' && typeof row.contentScore === 'number' && typeof row.precisionScore === 'number' && typeof row.submitCount === 'number'
                          ? `内容 ${row.contentScore} 分${row.contradictionPenalty ? `（错答 -${row.contradictionPenalty}）` : ''} · 提交 ${row.submitCount} 次 · 精准分 ${row.precisionScore}${typeof row.hintsUsedAtSubmit === 'number' ? `（当时 ${row.hintsUsedAtSubmit} 提示）` : ''} · 核心因果 ${Math.round(row.coreCausal * 100)}% · 关键反转 ${Math.round(row.reverse * 100)}%`
                          : `核心因果 ${Math.round(row.coreCausal * 100)}% · 关键反转 ${Math.round(row.reverse * 100)}% · ${row.status === 'locked' ? '已提交' : row.status === 'skip' ? '已跳过' : '缺交'}`}
                      </p>
                      {contribution && (contribution.totalQuestions > 0 || contribution.factClueCount > 0 || typeof row.questionsAtSubmit === 'number') && (
                        <div className="contribution-pills">
                          {contribution.totalQuestions > 0 && (
                            <span>提问 {contribution.totalQuestions} 次（有效 {contribution.advancingQuestions}）</span>
                          )}
                          {contribution.keyHitCount > 0 && (
                            <span className="is-highlight">
                              破局 {contribution.keyHitCount} 条
                              {contribution.keyHitNumbers.length > 0 ? `（${contribution.keyHitNumbers.slice(0, 3).map((n) => `#Q${n}`).join('、')}）` : ''}
                            </span>
                          )}
                          {contribution.factClueCount > 0 && <span>收录线索 {contribution.factClueCount} 条</span>}
                          {row.status === 'locked' && typeof row.questionsAtSubmit === 'number' && (
                            <span>第 #{row.questionsAtSubmit} 问后锁定</span>
                          )}
                        </div>
                      )}
                      {row.contradictionNote && (
                        <p className="score-contradiction">错答提示：{row.contradictionNote}</p>
                      )}
                      {row.feedback?.trim() && <p className="score-feedback">{row.feedback.trim()}</p>}
                      {row.draft && <p className="submission-text">{draftText(row.draft)}</p>}
                      <div className="rubric-items">
                        {row.items.map((item) => {
                          const status = resolveMatchStatus(item);
                          const earned = item.earnedWeight ?? (status === 'full' ? item.weight : status === 'partial' ? Math.round(item.weight * 0.5) : 0);
                          const icon = status === 'full' ? '✓' : status === 'partial' ? '◐' : '×';
                          const cls = status === 'full' ? 'matched' : status === 'partial' ? 'partial' : '';
                          const weightText = status === 'partial' ? `得 ${earned}/${item.weight}` : `权重 ${item.weight}`;
                          return (
                            <span className={cls} key={item.id}>
                              {icon} {rubricLabel(item)} · {weightText}
                            </span>
                          );
                        })}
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
