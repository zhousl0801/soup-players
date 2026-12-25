import { io } from 'socket.io-client';
import type {
  Ack,
  ClientToServerEvents,
  JoinResult,
  SessionInfo,
} from '../shared/contracts';

export class CommandError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code;
  }
}

export const socket = io({
  autoConnect: false,
  transports: ['websocket'],
});

export function commandId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function emitCommand<T = undefined>(
  event: keyof ClientToServerEvents,
  payload: unknown,
  timeoutMs = 10_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('请求超时，请检查连接后重试'));
    }, timeoutMs);
    socket.emit(event as never, payload as never, ((response: Ack<T>) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (!response) {
        reject(new Error('连接已断开，请重试'));
      } else if (response.ok) {
        resolve(response.data as T);
      } else {
        reject(new CommandError(response.error.code, response.error.message));
      }
    }) as never);
  });
}

export function saveSession(session: SessionInfo): void {
  try {
    localStorage.setItem(`soup:session:${session.roomCode}`, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

export function loadSession(code: string): SessionInfo | null {
  try {
    const raw = localStorage.getItem(`soup:session:${code}`);
    return raw ? JSON.parse(raw) as SessionInfo : null;
  } catch {
    return null;
  }
}

export function clearSession(code: string): void {
  try {
    localStorage.removeItem(`soup:session:${code}`);
  } catch {
    // ignore storage errors
  }
}

export async function joinRoom(
  event: 'room:create' | 'room:join' | 'room:resume',
  payload: unknown,
): Promise<JoinResult> {
  const result = await emitCommand<JoinResult>(event, payload);
  saveSession({ roomCode: result.roomCode, playerId: result.playerId, token: result.token });
  return result;
}
