import { useCallback, useEffect, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { clearSession, commandId, CommandError, joinRoom, loadSession, socket } from '../api';
import type { ColorId, JoinResult, RoomSnapshot } from '../../shared/contracts';
import { ClaudeMark } from './Claude';

const LAST_ROOM_KEY = 'soup:last-room';
const STALE_SESSION_CODES = new Set(['INVALID_SESSION', 'ROOM_NOT_FOUND', 'ROOM_DISSOLVED']);

function readActiveLastRoom(): string | null {
  try {
    const code = localStorage.getItem(LAST_ROOM_KEY)?.trim().toUpperCase();
    if (!code) return null;
    return loadSession(code) ? code : null;
  } catch {
    return null;
  }
}

function clearLastRoom(): void {
  try {
    localStorage.removeItem(LAST_ROOM_KEY);
  } catch {
    // ignore storage errors
  }
}

interface AccessState {
  required: boolean;
  authorized: boolean;
}

interface HomeProps {
  onJoined: (result: JoinResult) => void;
  onError: (message: string) => void;
  nicknameValue: string;
  onNicknameChange: (value: string) => void;
  preferredColor: ColorId;
  manualJoinRef: MutableRefObject<boolean>;
  autoResumeRef: MutableRefObject<Promise<void> | null>;
  snapshotRef: MutableRefObject<RoomSnapshot | null>;
  resetNonce: number;
  onBusyChange?: (busy: boolean) => void;
}

function ArrowUpIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="19" x2="12" y2="5" />
      <polyline points="5 12 12 5 19 12" />
    </svg>
  );
}

export function Home({
  onJoined,
  onError,
  nicknameValue,
  onNicknameChange,
  preferredColor,
  manualJoinRef,
  autoResumeRef,
  snapshotRef,
  resetNonce,
  onBusyChange,
}: HomeProps) {
  const initialRoom = new URLSearchParams(location.search).get('room') ?? '';
  const [mode, setMode] = useState<'create' | 'join'>(initialRoom ? 'join' : 'create');
  const [code, setCode] = useState(initialRoom.toUpperCase());
  const [lastRoomCode, setLastRoomCode] = useState<string | null>(() => readActiveLastRoom());
  const [accessStatus, setAccessStatus] = useState<AccessState | null>(null);
  const [accessCode, setAccessCode] = useState('');
  const [busy, setBusy] = useState(false);
  const accessPromiseRef = useRef<Promise<AccessState> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (resetNonce === 0) return;
    setMode('create');
    setCode('');
    setLastRoomCode(readActiveLastRoom());
  }, [resetNonce]);

  const probeAccess = useCallback((): Promise<AccessState> => {
    if (accessPromiseRef.current) return accessPromiseRef.current;
    const pending = fetch('/api/access')
      .then((response) => {
        if (!response.ok) throw new Error('无法检查访问状态');
        return response.json() as Promise<AccessState>;
      })
      .then((data) => {
        const next: AccessState = { required: Boolean(data.required), authorized: Boolean(data.authorized) };
        if (mountedRef.current) setAccessStatus(next);
        return next;
      })
      .catch((error: unknown) => {
        accessPromiseRef.current = null;
        throw error;
      });
    accessPromiseRef.current = pending;
    return pending;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void probeAccess().catch(() => {
      // Defer error reporting until submit if access endpoint is unreachable.
    });
    return () => {
      mountedRef.current = false;
      onBusyChange?.(false);
    };
  }, [probeAccess, onBusyChange]);

  const needsAccessCode = Boolean(accessStatus && accessStatus.required && !accessStatus.authorized);

  async function connectIfNeeded(): Promise<void> {
    const access = await probeAccess();
    if (access.required && !access.authorized) {
      if (!accessCode) throw new Error('请输入访问口令');
      const response = await fetch('/api/access', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: accessCode }),
      });
      const result = await response.json() as { ok: boolean; error?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? '访问口令不正确');
      const authorizedState: AccessState = { required: true, authorized: true };
      accessPromiseRef.current = Promise.resolve(authorizedState);
      if (mountedRef.current) {
        setAccessCode('');
        setAccessStatus(authorizedState);
      }
    }
    if (socket.connected) return;
    socket.connect();
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.clearTimeout(timer);
        socket.off('connect', handleConnect);
        socket.off('connect_error', handleConnectError);
      };
      const handleConnect = () => {
        cleanup();
        resolve();
      };
      const handleConnectError = (error: Error) => {
        cleanup();
        if (error.message === 'ACCESS_REQUIRED') {
          const requiredState: AccessState = { required: true, authorized: false };
          accessPromiseRef.current = Promise.resolve(requiredState);
          if (mountedRef.current) setAccessStatus(requiredState);
          reject(new Error('访问口令已失效，请重新输入'));
          return;
        }
        reject(new Error('暂时无法连接服务'));
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error('连接超时'));
      }, 8000);
      socket.once('connect', handleConnect);
      socket.once('connect_error', handleConnectError);
    });
  }

  async function handleSubmit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    const nickname = nicknameValue.trim();
    if (!nickname) {
      onError('请先填写昵称');
      return;
    }
    const normalizedCode = code.trim().toUpperCase();
    if (mode === 'join' && normalizedCode.length !== 6) {
      onError('请填写 6 位房间邀请码');
      return;
    }
    manualJoinRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    try {
      if (autoResumeRef.current) {
        await autoResumeRef.current;
        if (snapshotRef.current) return;
      }
      await connectIfNeeded();
      try {
        localStorage.setItem('soup:nickname', nickname);
      } catch {
        // ignore storage errors
      }
      if (mode === 'create') {
        onJoined(await joinRoom('room:create', { nickname, color: preferredColor, commandId: commandId() }));
      } else {
        const existingSession = loadSession(normalizedCode);
        if (existingSession) {
          try {
            onJoined(await joinRoom('room:resume', { code: normalizedCode, token: existingSession.token, commandId: commandId() }));
            return;
          } catch (error) {
            const matchesLastRoom = (() => {
              try {
                return localStorage.getItem(LAST_ROOM_KEY)?.trim().toUpperCase() === normalizedCode;
              } catch {
                return false;
              }
            })();
            if (error instanceof CommandError && (error.code === 'ROOM_NOT_FOUND' || error.code === 'ROOM_DISSOLVED')) {
              clearSession(normalizedCode);
              if (matchesLastRoom) {
                clearLastRoom();
                if (mountedRef.current) setLastRoomCode(null);
              }
              throw error;
            }
            if (!(error instanceof CommandError && error.code === 'INVALID_SESSION')) throw error;
            clearSession(normalizedCode);
            if (matchesLastRoom) {
              clearLastRoom();
              if (mountedRef.current) setLastRoomCode(null);
            }
          }
        }
        onJoined(await joinRoom('room:join', { nickname, code: normalizedCode, color: preferredColor, commandId: commandId() }));
      }
    } catch (error) {
      if (!snapshotRef.current && socket.connected && !(error instanceof CommandError)) {
        socket.disconnect();
      }
      onError(error instanceof Error ? error.message : (mode === 'create' ? '创建会话失败' : '加入会话失败'));
    } finally {
      manualJoinRef.current = false;
      onBusyChange?.(false);
      if (mountedRef.current) setBusy(false);
    }
  }

  async function resumeLastRoom(): Promise<void> {
    if (!lastRoomCode || busy) return;
    const session = loadSession(lastRoomCode);
    if (!session) {
      clearLastRoom();
      setLastRoomCode(null);
      return;
    }
    manualJoinRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    try {
      if (autoResumeRef.current) {
        await autoResumeRef.current;
        if (snapshotRef.current) return;
      }
      await connectIfNeeded();
      onJoined(await joinRoom('room:resume', { code: lastRoomCode, token: session.token, commandId: commandId() }));
    } catch (error) {
      if (error instanceof CommandError && STALE_SESSION_CODES.has(error.code)) {
        clearSession(lastRoomCode);
        clearLastRoom();
        if (mountedRef.current) setLastRoomCode(null);
        const url = new URL(location.href);
        if (url.searchParams.get('room')?.trim().toUpperCase() === lastRoomCode) {
          url.searchParams.delete('room');
          history.replaceState({}, '', url);
        }
      }
      if (!snapshotRef.current && socket.connected && !(error instanceof CommandError)) {
        socket.disconnect();
      }
      onError(error instanceof Error ? error.message : '恢复会话失败');
    } finally {
      manualJoinRef.current = false;
      onBusyChange?.(false);
      if (mountedRef.current) setBusy(false);
    }
  }

  const normalizedInputCode = code.trim().toUpperCase();
  const showResumeBar = Boolean(
    lastRoomCode
    && loadSession(lastRoomCode)
    && !(mode === 'join' && normalizedInputCode && normalizedInputCode !== lastRoomCode),
  );

  return (
    <main className="home-canvas">
      <div className="home-container">
        <div className="home-greeting">
          <ClaudeMark size={38} />
          <h1>你好，今天聊点什么？</h1>
        </div>

        {showResumeBar && lastRoomCode && (
          <section className="home-resume-bar" aria-label="返回进行中的会话">
            <span className="home-resume-text">
              继续进行中的会话 <code>{lastRoomCode}</code>
            </span>
            <div className="home-resume-actions">
              <button
                type="button"
                className="btn btn-sm primary"
                disabled={busy}
                onClick={() => void resumeLastRoom()}
              >
                返回会话
              </button>
              <button
                type="button"
                className="btn btn-sm ghost"
                disabled={busy}
                onClick={() => {
                  clearLastRoom();
                  setLastRoomCode(null);
                }}
              >
                忽略
              </button>
            </div>
          </section>
        )}

        <form className="home-card" onSubmit={(event) => void handleSubmit(event)}>
          <div className="home-fields">
            <div className="home-nickname-field">
              <input
                id="nickname"
                aria-label="昵称"
                aria-describedby="nickname-hint"
                value={nicknameValue}
                maxLength={20}
                onChange={(event) => onNicknameChange(event.target.value)}
                placeholder="请先输入昵称…"
                autoComplete="off"
              />
              <span className="home-field-hint" id="nickname-hint">
                {mode === 'join' ? '重名也可以加入，进入房间后可修改昵称。' : '请先填写昵称，进入房间后也可以修改。'}
              </span>
            </div>
            {mode === 'join' && (
              <input
                aria-label="房间邀请码"
                value={code}
                maxLength={6}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="输入 6 位邀请码"
                autoComplete="off"
              />
            )}
            {needsAccessCode && (
              <input
                id="access-code"
                aria-label="访问口令"
                type="password"
                value={accessCode}
                maxLength={200}
                onChange={(event) => setAccessCode(event.target.value)}
                placeholder="输入访问口令"
                autoComplete="off"
              />
            )}
          </div>

          <div className="home-card-bar">
            <div className="segmented" role="tablist" aria-label="会话方式">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'create'}
                className={mode === 'create' ? 'active' : ''}
                onClick={() => setMode('create')}
              >
                新建会话
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'join'}
                className={mode === 'join' ? 'active' : ''}
                onClick={() => setMode('join')}
              >
                加入会话
              </button>
            </div>

            <button
              type="submit"
              className="btn-submit-pill"
              disabled={busy}
            >
              <span>{mode === 'create' ? '开始会话' : '加入会话'}</span>
              <span className="btn-submit-icon"><ArrowUpIcon /></span>
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
