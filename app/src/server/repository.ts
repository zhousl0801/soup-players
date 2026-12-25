import type { RoomInternal, RoomRepository } from './types.js';

/** In-memory repository retained for isolated domain tests. */
export class MemoryRoomRepository implements RoomRepository {
  private readonly rooms = new Map<string, RoomInternal>();

  get(code: string): RoomInternal | undefined {
    return this.rooms.get(code);
  }

  list(): RoomInternal[] {
    return [...this.rooms.values()];
  }

  save(room: RoomInternal): void {
    this.rooms.set(room.code, room);
  }

  delete(code: string): void {
    this.rooms.delete(code);
  }
}
