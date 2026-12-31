import type { Db } from "./db.ts";
import { addNights } from "./nights.ts";

export interface FreeRoom {
  roomId: string;
  number: string;
}

/** Some nights in one room. `until` is the morning the guest leaves it. */
export interface Part extends FreeRoom {
  from: string;
  until: string;
}

const inList = (values: readonly string[]) => values.map(() => "?").join(", ");

/** The rooms of a type that nobody holds, nothing closes and nobody is offered, for each night. Lowest floor and number first. */
function freeByNight(db: Db, roomTypeId: string, nights: readonly string[]): Map<string, FreeRoom[]> {
  const rooms = db.prepare(`
    SELECT id AS roomId, number FROM rooms WHERE room_type_id = ? AND removed_at IS NULL ORDER BY floor, length(number), number`)
    .all(roomTypeId) as FreeRoom[];
  const taken = new Set(db.prepare(`
    SELECT night || room_id FROM room_nights WHERE occupies = 1 AND room_id IS NOT NULL AND night IN (${inList(nights)})
    UNION SELECT night || room_id FROM closed_nights WHERE night IN (${inList(nights)})
    UNION SELECT night || room_id FROM offered_nights WHERE night IN (${inList(nights)})`)
    .pluck().all(...nights, ...nights, ...nights) as string[]);
  return new Map(nights.map((night) => [night, rooms.filter(({ roomId }) => !taken.has(night + roomId))]));
}

/** Rooms of a type that are free on all of these nights. */
export function freeRooms(db: Db, roomTypeId: string, nights: readonly string[]): FreeRoom[] {
  const free = [...freeByNight(db, roomTypeId, nights).values()];
  return free[0]?.filter(({ roomId }) => free.every((rooms) => rooms.some((room) => room.roomId === roomId))) ?? [];
}

/**
 * Shares nights over rooms with as few moves as possible: always the room that stays free longest.
 * One part means one room for the whole stay. Null when some night has no room at all.
 */
export function shareRooms(db: Db, roomTypeId: string, nights: readonly string[]): Part[] | null {
  const free = freeByNight(db, roomTypeId, nights);
  const parts: Part[] = [];
  for (let at = 0; at < nights.length;) {
    let rooms = free.get(nights[at]!)!;
    if (rooms.length === 0) return null;
    let end = at + 1;
    for (; end < nights.length; end++) {
      const stay = free.get(nights[end]!)!;
      const still = rooms.filter(({ roomId }) => stay.some((room) => room.roomId === roomId));
      if (still.length === 0) break;
      rooms = still;
    }
    parts.push({ ...rooms[0]!, from: nights[at]!, until: addNights(nights[end - 1]!, 1) });
    at = end;
  }
  return parts;
}
