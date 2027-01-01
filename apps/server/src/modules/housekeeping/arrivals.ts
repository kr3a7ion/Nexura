// Who comes today, into which room.
import { workingDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";

export interface Arrival {
  roomId: string;
  bookingId: string;
  adults: number;
  children: number;
  eta: string;
  requests: string;
  isRush: 0 | 1;
}

export const arrivalsToday = (db: Db, now: number) => db.prepare(`
  SELECT n.room_id AS roomId, b.id AS bookingId, b.adults, b.children, b.eta, b.requests,
         EXISTS (SELECT 1 FROM rushes WHERE room_id = n.room_id AND booking_id = b.id) AS isRush
  FROM room_nights n JOIN bookings b ON b.id = n.booking_id
  WHERE n.night = ? AND n.occupies = 1 AND n.room_id IS NOT NULL AND b.status = 'confirmed'`).all(workingDay(db, now)) as Arrival[];

export const isClosedToday = (db: Db, roomId: string, now: number): boolean =>
  db.prepare("SELECT EXISTS (SELECT 1 FROM closed_nights WHERE room_id = ? AND night = ?)").pluck().get(roomId, workingDay(db, now)) === 1;
