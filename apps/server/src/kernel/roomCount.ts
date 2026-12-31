import type { Db } from "./db.ts";
import { addNights } from "./nights.ts";

export interface NightCount {
  night: string;
  roomTypeId: string;
  total: number;
  /** Without the rooms that are closed that night. */
  toSell: number;
  booked: number;
  /** Below zero when more is booked than there are rooms to sell. */
  free: number;
}

/**
 * Counts each room type on each night, in order. This is the only count of rooms there is: bookings
 * are refused by it, and screens show it. Rooms held for groups join it in Part 6b.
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
  const types = db.prepare(`
    SELECT t.id, count(r.id) AS total FROM room_types t LEFT JOIN rooms r ON r.room_type_id = t.id AND r.removed_at IS NULL
    WHERE t.removed_at IS NULL GROUP BY t.id ORDER BY t.position, t.id`).all() as { id: string; total: number }[];

  return Array.from({ length: nights }, (_, i) => addNights(from, i)).flatMap((night) =>
    types.map(({ id, total }) => {
      const toSell = total - closed(night, id);
      return { night, roomTypeId: id, total, toSell, booked: booked(night, id), free: toSell - booked(night, id) };
    }));
}
