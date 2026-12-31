import type { Db } from "./db.ts";
import { addNights } from "./nights.ts";

export interface NightCount {
  night: string;
  roomTypeId: string;
  total: number;
  /** Without the rooms that are closed that night. */
  toSell: number;
  booked: number;
  /** Promised to groups or offered to waiting guests, and not booked yet. */
  held: number;
  /** Below zero when more is booked than there are rooms to sell. */
  free: number;
}

export interface Hold {
  night: string;
  roomTypeId: string;
  /** Null for a room offered to a waiting guest. */
  groupId: string | null;
  rooms: number;
}

/**
 * The rooms still held on each night, from one day until another. Of a group's rooms, those its guests have
 * taken are booked and no longer held. One whose guest cancels is held again, until the group's rooms are released.
 */
export const heldRooms = (db: Db, from: string, until: string): Hold[] => db.prepare(`
  SELECT night, roomTypeId, groupId, held - taken AS rooms FROM (
    SELECT g.night, g.room_type_id AS roomTypeId, g.group_id AS groupId, g.held,
           (SELECT count(*) FROM room_nights n JOIN bookings b ON b.id = n.booking_id
            WHERE n.night = g.night AND n.room_type_id = g.room_type_id AND n.occupies = 1 AND b.group_id = g.group_id) AS taken
    FROM group_rooms g WHERE g.released_at IS NULL AND g.night >= @from AND g.night < @until)
  WHERE held > taken
  UNION ALL
  SELECT o.night, r.room_type_id, NULL, count(*) FROM offered_nights o JOIN rooms r ON r.id = o.room_id
  WHERE o.night >= @from AND o.night < @until GROUP BY o.night, r.room_type_id
  ORDER BY 1, 2, 3`).all({ from, until }) as Hold[];

/**
 * Counts each room type on each night, in order. This is the only count of rooms there is: bookings
 * are refused by it, and screens show it.
 */
export function countNights(db: Db, from: string, nights: number): NightCount[] {
  const until = addNights(from, nights);
  /** Counts by night and type. */
  const tally = (sql: string) => {
    const rows = db.prepare(sql).raw().all(from, until) as [night: string, roomTypeId: string, count: number][];
    const counts = new Map(rows.map(([night, type, count]) => [night + type, count]));
    return (night: string, type: string) => counts.get(night + type) ?? 0;
  };
  const closed = tally(`
    SELECT c.night, r.room_type_id, count(DISTINCT r.id) FROM closed_nights c JOIN rooms r ON r.id = c.room_id
    WHERE c.night >= ? AND c.night < ? AND r.removed_at IS NULL GROUP BY c.night, r.room_type_id`);
  const booked = tally(`
    SELECT night, room_type_id, count(*) FROM room_nights
    WHERE night >= ? AND night < ? AND occupies = 1 GROUP BY night, room_type_id`);
  const held = new Map<string, number>();
  for (const { night, roomTypeId, rooms } of heldRooms(db, from, until)) held.set(night + roomTypeId, (held.get(night + roomTypeId) ?? 0) + rooms);
  const types = db.prepare(`
    SELECT t.id, count(r.id) AS total FROM room_types t LEFT JOIN rooms r ON r.room_type_id = t.id AND r.removed_at IS NULL
    WHERE t.removed_at IS NULL GROUP BY t.id ORDER BY t.position, t.id`).all() as { id: string; total: number }[];

  return Array.from({ length: nights }, (_, i) => addNights(from, i)).flatMap((night) =>
    types.map(({ id, total }) => {
      const toSell = total - closed(night, id);
      const counts = { booked: booked(night, id), held: held.get(night + id) ?? 0 };
      return { night, roomTypeId: id, total, toSell, ...counts, free: toSell - counts.booked - counts.held };
    }));
}
