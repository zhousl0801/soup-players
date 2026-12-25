import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PLAYER_COLORS,
  type ClientToServerEvents,
  type ColorId,
  type JoinResult,
  type RoomSnapshot,
} from '../shared/contracts';
import { clearSession, commandId, CommandError, emitCommand, joinRoom, loadSession, socket } from './api';
import { CommandContext } from './command-context';
import { ClaudeMark, MemberAvatar } from './components/Claude';
import { Home } from './components/Home';
import { Lobby } from './components/Lobby';
import { Game } from './components/Game';
import { Result } from './components/Result';
import { useFocusTrap } from './use-focus-trap';

const STALE_SESSION_CODES = new Set(['INVALID_SESSION', 'ROOM_NOT_FOUND', 'ROOM_DISSOLVED']);
const MISSING_ROOM_CODES = new Set(['ROOM_NOT_FOUND', 'ROOM_DISSOLVED']);
const LAST_ROOM_KEY = 'soup:last-room';

function setLastRoom(code: string): void {
  try {
    localStorage.setItem(LAST_ROOM_KEY, code);
  } catch {
    // ignore storage errors
  }
}

function clearLastRoom(expectedCode?: string): void {
  try {
    if (expectedCode) {
      const current = localStorage.getItem(LAST_ROOM_KEY)?.trim().toUpperCase();
      if (current !== expectedCode.trim().toUpperCase()) return;
    }
    localStorage.removeItem(LAST_ROOM_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadPreferredColor(): ColorId {
  try {
    const raw = localStorage.getItem('soup:color');
    return PLAYER_COLORS.some((item) => item.id === raw) ? (raw as ColorId) : 'c1';
  } catch {
    return 'c1';
  }
}

function SidebarToggleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <line x1="9" y1="4" x2="9" y2="20" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="7" x2="20" y2="7" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="17" x2="20" y2="17" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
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

function copySelection(link: string): boolean {
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = link;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;font-size:16px';
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

function InviteLink({ roomCode }: { roomCode: string }) {
  const [status, setStatus] = useState<'idle' | 'pending' | 'copied' | 'manual'>('idle');
  const button = useRef<HTMLButtonElement>(null);
  const url = new URL(location.href);
  url.searchParams.set('room', roomCode);
  const link = url.toString();
  const copied = status === 'copied';

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setStatus('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyInviteLink() {
    if (navigator.clipboard?.writeText) {
      setStatus('pending');
      try {
        await navigator.clipboard.writeText(link);
        setStatus('copied');
        return;
      } catch {
        if (!button.current) return;
      }
    }
    // Keep the HTTP fallback in the original click event for user activation.
    setStatus(copySelection(link) ? 'copied' : 'manual');
  }

  return (
    <>
      <button ref={button} type="button" className="sidebar-copy-btn"
        disabled={status === 'pending'} onClick={() => void copyInviteLink()}>
        {copied ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">{copied ? '已复制邀请链接' : '复制邀请链接'}</span>
      </button>
      {status === 'manual' && (
        <label className="sidebar-invite-manual">
          请手动复制邀请链接
          <textarea readOnly rows={3} value={link} onFocus={event => event.currentTarget.select()}
            onClick={event => event.currentTarget.select()} />
        </label>
      )}
    </>
  );
}

export function App() {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(socket.connected);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [localNickname, setLocalNickname] = useState('');
  const [localColor, setLocalColor] = useState<ColorId>(loadPreferredColor);
  const [editNickname, setEditNickname] = useState('');
  const [editColor, setEditColor] = useState<ColorId>('c1');
  const [homeResetNonce, setHomeResetNonce] = useState(0);
  const [autoResuming, setAutoResuming] = useState(false);
  const [homeBusy, setHomeBusy] = useState(false);
  const resuming = useRef<Promise<void> | null>(null);
  const autoResumingRef = useRef(false);
  const manualJoinRef = useRef(false);
  const snapshotRef = useRef<RoomSnapshot | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const mobileCloseRef = useRef<HTMLButtonElement>(null);
  const settingsDialogRef = useRef<HTMLDivElement>(null);
  const settingsCloseRef = useRef<HTMLButtonElement>(null);
  const leaveDialogRef = useRef<HTMLDivElement>(null);
  const leaveCancelRef = useRef<HTMLButtonElement>(null);

  snapshotRef.current = snapshot;

  const me = snapshot?.players.find((player) => player.id === snapshot.meId) ?? null;

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);

  useEffect(() => {
    if (!snapshot || (snapshot.phase !== 'game' && snapshot.phase !== 'result')) {
      setLeaveConfirmOpen(false);
    }
  }, [snapshot?.phase, snapshot?.code]);

  useFocusTrap(mobileMenuOpen && !settingsOpen && !leaveConfirmOpen, sidebarRef, mobileCloseRef, () => setMobileMenuOpen(false));
  useFocusTrap(settingsOpen && !leaveConfirmOpen, settingsDialogRef, settingsCloseRef, () => setSettingsOpen(false));
  useFocusTrap(leaveConfirmOpen, leaveDialogRef, leaveCancelRef, () => setLeaveConfirmOpen(false));

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const media = window.matchMedia('(min-width: 768px)');
    const onChange = () => {
      if (media.matches) setMobileMenuOpen(false);
    };
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [mobileMenuOpen]);

  const onJoined = useCallback((result: JoinResult) => {
    snapshotRef.current = result.snapshot;
    setSnapshot(result.snapshot);
    setMessage('');
    setMobileMenuOpen(false);
    const joinedMe = result.snapshot.players.find((player) => player.id === result.snapshot.meId);
    if (joinedMe) setLocalNickname(joinedMe.nickname);
    const url = new URL(location.href);
    url.searchParams.set('room', result.roomCode);
    history.replaceState({}, '', url);
  }, []);

  const setAutoResumeActive = useCallback((active: boolean) => {
    autoResumingRef.current = active;
    setAutoResuming(active);
  }, []);

  useEffect(() => {
    const onSnapshot = (next: RoomSnapshot) => {
      if (!snapshotRef.current || snapshotRef.current.code !== next.code) return;
      if (next.phase === 'dissolved') clearLastRoom(next.code);
      snapshotRef.current = next;
      setSnapshot(next);
    };
    const onConnect = () => {
      setConnected(true);
      const code = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
      if (!code || resuming.current || manualJoinRef.current) {
        if (!resuming.current) setAutoResumeActive(false);
        return;
      }
      const session = loadSession(code);
      if (!session) {
        setAutoResumeActive(false);
        return;
      }
      setAutoResumeActive(true);
      const pending = joinRoom('room:resume', { code, token: session.token, commandId: commandId() })
        .then(onJoined)
        .catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : '连接失败';
          if (error instanceof CommandError && STALE_SESSION_CODES.has(error.code)) {
            clearSession(code);
            clearLastRoom(code);
          }
          if (error instanceof CommandError && MISSING_ROOM_CODES.has(error.code)) {
            const url = new URL(location.href);
            if (url.searchParams.get('room')?.trim().toUpperCase() === code) {
              url.searchParams.delete('room');
              history.replaceState({}, '', url);
            }
            setHomeResetNonce((value) => value + 1);
          }
          snapshotRef.current = null;
          setSnapshot(null);
          setLocalNickname('');
          if (socket.connected) socket.disconnect();
          setMessage(`恢复会话失败：${reason}`);
        })
        .finally(() => {
          resuming.current = null;
          setAutoResumeActive(false);
        });
      resuming.current = pending;
    };
    const onDisconnect = () => setConnected(false);
    const onConnectError = (error: Error) => {
      setConnected(false);
      if (!resuming.current) setAutoResumeActive(false);
      if (error.message === 'ACCESS_REQUIRED') {
        snapshotRef.current = null;
        setSnapshot(null);
        setLocalNickname('');
        setMessage('访问口令缺失或已失效，请重新输入');
      }
    };
    socket.on('room:snapshot', onSnapshot);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    const initialCode = new URLSearchParams(location.search).get('room')?.trim().toUpperCase();
    if (!socket.connected && initialCode && loadSession(initialCode)) {
      setAutoResumeActive(true);
      socket.connect();
    }
    if (socket.connected) onConnect();
    return () => {
      socket.off('room:snapshot', onSnapshot);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
    };
  }, [onJoined, setAutoResumeActive]);

  const run = useCallback(async (event: keyof ClientToServerEvents, payload: unknown = {}) => {
    setBusy(true);
    try {
      const body = typeof payload === 'object' && payload !== null
        ? { ...payload, commandId: (payload as { commandId?: string }).commandId ?? commandId() }
        : payload;
      await emitCommand(event, body, event === 'result:reveal' ? 12_000 : 10_000);
      setMessage('');
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '操作失败，请重试');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const startNewHomeSession = useCallback(() => {
    if (resuming.current || autoResumingRef.current || manualJoinRef.current) return;
    if (!snapshotRef.current && socket.connected) socket.disconnect();
    snapshotRef.current = null;
    setSnapshot(null);
    setLocalNickname('');
    setMessage('');
    setMobileMenuOpen(false);
    setSettingsOpen(false);
    setLeaveConfirmOpen(false);
    setHomeResetNonce((value) => value + 1);
    const url = new URL(location.href);
    url.searchParams.delete('room');
    history.replaceState({}, '', url);
  }, []);

  const resetToHome = useCallback((codeToClear?: string) => {
    if (codeToClear) {
      clearSession(codeToClear);
      clearLastRoom(codeToClear);
    } else {
      clearLastRoom();
    }
    startNewHomeSession();
  }, [startNewHomeSession]);

  const executeLeave = useCallback(() => {
    setLeaveConfirmOpen(false);
    if (!snapshot) {
      startNewHomeSession();
      return;
    }
    const code = snapshot.code;
    const shouldClear = snapshot.phase === 'lobby' || snapshot.phase === 'dissolved';
    if (snapshot.phase === 'dissolved' && !socket.connected) {
      resetToHome(code);
      return;
    }
    void run('room:leave').then((ok) => {
      if (!ok) {
        if (snapshot.phase === 'dissolved') resetToHome(code);
        return;
      }
      if (shouldClear) {
        clearSession(code);
        clearLastRoom(code);
      } else {
        setLastRoom(code);
      }
      snapshotRef.current = null;
      setSnapshot(null);
      setLocalNickname('');
      setMobileMenuOpen(false);
      setSettingsOpen(false);
      setHomeResetNonce((value) => value + 1);
      const url = new URL(location.href);
      url.searchParams.delete('room');
      history.replaceState({}, '', url);
    });
  }, [snapshot, run, resetToHome, startNewHomeSession]);

  const requestLeave = useCallback(() => {
    if (snapshot && (snapshot.phase === 'game' || snapshot.phase === 'result')) {
      setMobileMenuOpen(false);
      setLeaveConfirmOpen(true);
      return;
    }
    executeLeave();
  }, [snapshot, executeLeave]);

  function openSettings(): void {
    setEditNickname(me?.nickname ?? localNickname);
    setEditColor(me?.color ?? localColor);
    setSettingsOpen(true);
    setMobileMenuOpen(false);
  }

  async function saveSettings(): Promise<void> {
    const trimmed = editNickname.trim();
    if (!trimmed && snapshot) {
      setMessage('请先填写昵称');
      return;
    }
    if (snapshot?.phase === 'lobby' && me) {
      const ok = await run('player:identity', { nickname: trimmed, color: editColor });
      if (ok) {
        setLocalNickname(trimmed);
        setLocalColor(editColor);
        localStorage.setItem('soup:nickname', trimmed);
        localStorage.setItem('soup:color', editColor);
        setSettingsOpen(false);
      }
      return;
    }
    if (!snapshot) {
      setLocalNickname(trimmed);
      setLocalColor(editColor);
      if (trimmed) localStorage.setItem('soup:nickname', trimmed);
      else localStorage.removeItem('soup:nickname');
      localStorage.setItem('soup:color', editColor);
      setSettingsOpen(false);
    }
  }

  const displayName = me?.nickname ?? (localNickname || '未设置');
  const displayColor = me?.color ?? localColor;
  const sortedPlayers = snapshot ? snapshot.players.slice().sort((a, b) => a.seat - b.seat) : [];
  const hasPlayedStories = Boolean(snapshot?.playedStoryIds.length);
  const inActiveRoom = Boolean(snapshot && snapshot.phase !== 'dissolved');
  const editableSettings = !snapshot || snapshot.phase === 'lobby';
  const hasTakenColor = Boolean(
    snapshot?.phase === 'lobby'
    && me
    && PLAYER_COLORS.some((item) => snapshot.players.some((player) => player.id !== me.id && player.color === item.id)),
  );

  let content = (
    <Home
      onJoined={onJoined}
      onError={setMessage}
      nicknameValue={localNickname}
      onNicknameChange={setLocalNickname}
      preferredColor={localColor}
      manualJoinRef={manualJoinRef}
      autoResumeRef={resuming}
      snapshotRef={snapshotRef}
      resetNonce={homeResetNonce}
      onBusyChange={setHomeBusy}
    />
  );
  if (snapshot?.phase === 'lobby') content = <Lobby snapshot={snapshot} />;
  if (snapshot?.phase === 'game') {
    content = (
      <Game
        key={`${snapshot.code}:${snapshot.roundId ?? snapshot.lockedStory?.storyId ?? ''}`}
        snapshot={snapshot}
        onLeave={requestLeave}
        onOpenSidebar={() => setMobileMenuOpen(true)}
      />
    );
  }
  if (snapshot?.phase === 'result') content = <Result snapshot={snapshot} onLeave={requestLeave} />;
  if (snapshot?.phase === 'dissolved') {
    content = (
      <main className="center-state">
        <ClaudeMark size={36} />
        <h1>房间已解散</h1>
        <p>该房间已解散，累计积分已清空。</p>
        <button className="btn primary" onClick={executeLeave}>返回首页</button>
      </main>
    );
  }

  return (
    <CommandContext.Provider value={{ run, busy }}>
      <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${mobileMenuOpen ? 'mobile-menu-open' : ''}`}>
        {mobileMenuOpen && (
          <div className="sidebar-backdrop" onClick={() => setMobileMenuOpen(false)} aria-hidden="true" />
        )}

        <aside
          ref={sidebarRef}
          className="app-sidebar"
          role={mobileMenuOpen ? 'dialog' : undefined}
          aria-modal={mobileMenuOpen ? true : undefined}
          aria-label="侧栏导航"
        >
          <div className="sidebar-top">
            <div className="sidebar-brand">
              <ClaudeMark size={22} />
              <span className="sidebar-brand-name">Claude</span>
            </div>
            <button
              type="button"
              className="icon-btn sidebar-collapse-btn"
              onClick={() => setSidebarCollapsed((value) => !value)}
              aria-label={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
              title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
            >
              <SidebarToggleIcon />
            </button>
            <button
              ref={mobileCloseRef}
              type="button"
              className="icon-btn sidebar-mobile-close"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="关闭侧栏"
            >
              <CloseIcon />
            </button>
          </div>

          {!inActiveRoom && (
            <button
              type="button"
              className="sidebar-new-chat"
              disabled={busy || autoResuming || homeBusy}
              onClick={() => {
                if (snapshot?.phase === 'dissolved') executeLeave();
                else startNewHomeSession();
              }}
              title="新建会话"
            >
              <span className="sidebar-new-icon"><PlusIcon /></span>
              <span className="sidebar-label">新建会话</span>
            </button>
          )}

          {inActiveRoom && snapshot && (
            <div className="sidebar-room-section">
              <div className="sidebar-room-card">
                <div className="sidebar-room-row">
                  <span className="sidebar-section-title">房间</span>
                  <code className="sidebar-room-code">{snapshot.code}</code>
                </div>
                <InviteLink key={snapshot.code} roomCode={snapshot.code} />
              </div>

              <div className="sidebar-members">
                <div className="sidebar-section-header">
                  <span className="sidebar-section-title">成员 {snapshot.players.length}/8</span>
                  {hasPlayedStories && <span className="sidebar-score-heading">房间积分</span>}
                </div>
                <ul className="sidebar-member-list">
                  {sortedPlayers.map((player) => (
                    <li className={`sidebar-member-item ${player.online ? '' : 'is-offline'}`} key={player.id}>
                      <MemberAvatar name={player.nickname} color={player.color} online={player.online} size="sm" />
                      <span className="sidebar-member-name">
                        {player.nickname}
                        {player.id === snapshot.meId && <span className="sidebar-me-tag">我</span>}
                      </span>
                      {!player.online && <span className="sidebar-offline-tag">离线</span>}
                      {player.isHost && <span className="sidebar-host-tag">房主</span>}
                      {snapshot.phase === 'lobby' && me?.isHost && !player.online && player.id !== snapshot.meId && (
                        <button
                          type="button"
                          className="sidebar-kick-btn"
                          disabled={busy}
                          aria-label={`移除离线成员 ${player.nickname}`}
                          title={`移除离线成员 ${player.nickname}`}
                          onClick={() => void run('room:kick-offline', { playerId: player.id })}
                        >
                          移除
                        </button>
                      )}
                      {hasPlayedStories && (
                        <span className="sidebar-member-score" aria-label={`${player.nickname}房间累计积分 ${snapshot.roomScores[player.id] ?? 0} 分`}>
                          {snapshot.roomScores[player.id] ?? 0} 分
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                className="sidebar-leave-btn"
                disabled={busy}
                onClick={requestLeave}
              >
                离开会话
              </button>
            </div>
          )}

          <div className="sidebar-spacer" />

          <div className="sidebar-footer">
            <button
              type="button"
              className="sidebar-profile-btn"
              onClick={openSettings}
              aria-label="个人设置"
              title="个人设置"
            >
              <MemberAvatar name={displayName} color={displayColor} size="sm" />
              <span className="sidebar-profile-info">
                <span className="sidebar-profile-name">{displayName}</span>
                <span className="sidebar-profile-sub">设置</span>
              </span>
            </button>
          </div>
        </aside>

        <div className={`app-main ${snapshot?.phase === 'game' ? 'is-game' : ''}`}>
          {snapshot?.phase !== 'game' && (
            <div className="mobile-topbar">
              <button
                type="button"
                className="icon-btn"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="打开侧栏"
              >
                <MenuIcon />
              </button>
              <div className="mobile-topbar-brand">
                <ClaudeMark size={20} />
                <span>Claude</span>
              </div>
              <span className="mobile-topbar-spacer" />
            </div>
          )}
          {content}
        </div>
      </div>

      {settingsOpen && (
        <div className="modal-mask" onClick={() => setSettingsOpen(false)}>
          <div
            ref={settingsDialogRef}
            className="settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="settings-title">设置</h2>
              <button ref={settingsCloseRef} type="button" className="icon-btn" onClick={() => setSettingsOpen(false)} aria-label="关闭设置">
                <CloseIcon />
              </button>
            </div>

            <div className="settings-body">
              <div className="settings-preview">
                <MemberAvatar
                  name={editableSettings ? (editNickname.trim() || displayName) : displayName}
                  color={editableSettings ? editColor : displayColor}
                  size="lg"
                />
                <div className="settings-preview-info">
                  <div className="settings-preview-name">
                    {editableSettings ? (editNickname.trim() || '未命名') : displayName}
                  </div>
                  {!editableSettings && (
                    <div className="settings-preview-sub">会话进行中不可修改</div>
                  )}
                </div>
              </div>

              {editableSettings && (
                <>
                  <div className="settings-field">
                    <label htmlFor="settings-nickname">昵称</label>
                    <input
                      id="settings-nickname"
                      value={editNickname}
                      maxLength={20}
                      onChange={(event) => setEditNickname(event.target.value)}
                      placeholder="输入昵称"
                    />
                  </div>

                  <div className="settings-field">
                    <div className="swatches" role="group" aria-label="头像颜色">
                      {PLAYER_COLORS.map((item) => {
                        const taken = Boolean(
                          snapshot?.phase === 'lobby'
                          && me
                          && snapshot.players.some((player) => player.id !== me.id && player.color === item.id),
                        );
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={`swatch ${editColor === item.id ? 'selected' : ''} ${taken ? 'taken' : ''}`}
                            style={{ backgroundColor: `${item.value}1f`, borderColor: editColor === item.id ? item.value : `${item.value}55` }}
                            disabled={taken}
                            aria-pressed={editColor === item.id}
                            title={taken ? `${item.name}已被其他成员占用` : item.name}
                            aria-label={taken ? `${item.name}（已被占用）` : item.name}
                            onClick={() => setEditColor(item.id)}
                          >
                            <ClaudeMark size={18} color={item.value} label={item.name} />
                          </button>
                        );
                      })}
                    </div>
                    {hasTakenColor && (
                      <span className="settings-hint">已被其他成员使用的颜色暂不可选</span>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="modal-footer">
              <button type="button" className="btn ghost" onClick={() => setSettingsOpen(false)}>
                {editableSettings ? '取消' : '关闭'}
              </button>
              {editableSettings && (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void saveSettings()}>保存</button>
              )}
            </div>
          </div>
        </div>
      )}

      {leaveConfirmOpen && snapshot && (
        <div className="modal-mask" onClick={() => setLeaveConfirmOpen(false)}>
          <div
            ref={leaveDialogRef}
            className="settings-modal confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="leave-confirm-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h2 id="leave-confirm-title">确定离开会话？</h2>
              <button type="button" className="icon-btn" onClick={() => setLeaveConfirmOpen(false)} aria-label="取消离开">
                <CloseIcon />
              </button>
            </div>
            <div className="settings-body">
              <p className="confirm-modal-copy">
                {me?.isHost
                  ? '你暂时离开后，房主将移交其他在线成员，你可从首页返回。'
                  : '离开后可从首页快速返回当前会话。'}
              </p>
            </div>
            <div className="modal-footer">
              <button ref={leaveCancelRef} type="button" className="btn ghost" onClick={() => setLeaveConfirmOpen(false)}>
                取消
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={executeLeave}>
                确认离开
              </button>
            </div>
          </div>
        </div>
      )}

      {snapshot && !connected && (
        <div className="connection-banner" role="status">正在重连，会话记录会保留…</div>
      )}
      {message && (
        <button type="button" className="toast" onClick={() => setMessage('')} aria-label="关闭提示">
          <span className="toast-text">{message}</span>
          <span className="toast-close" aria-hidden="true">×</span>
        </button>
      )}
    </CommandContext.Provider>
  );
}
