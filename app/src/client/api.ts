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
  return crypto.randomUUID();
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
