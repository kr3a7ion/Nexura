// A guest in the house, and the room they are in.
import type { Booking } from "../reservations/public.ts";
import type { AppError, Extra } from "../../kernel/appError.ts";
import { timeOn } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { cleaningOf } from "../housekeeping/public.ts";
import { findBooking, summaryOf } from "../reservations/public.ts";
import { readHotel } from "../settings/public.ts";

type Refusing<Code extends string> = { db: Db; refuse(code: Code, message: string, extra?: Extra): AppError };

export function getBooking({ db, refuse }: Refusing<"NO_SUCH_BOOKING">, bookingId: string): Booking {
  const booking = findBooking(db, bookingId);
  if (!booking) throw refuse("NO_SUCH_BOOKING", "There is no such booking.");
  return booking;
}

/** For a form that was opened with this version of the booking. */
export function mustBeCurrent({ db, refuse }: Refusing<"CHANGED">, booking: Booking, version: number): void {
  if (booking.version === version) return;
  throw refuse("CHANGED", "Someone else changed this booking.", { details: { current: summaryOf(db, booking) } });
}

export function getStay(context: Refusing<"NO_SUCH_BOOKING" | "NOT_IN_HOUSE">, bookingId: string): Booking {
  const booking = getBooking(context, bookingId);
  if (booking.status !== "in house") throw context.refuse("NOT_IN_HOUSE", "This guest is not in the house.");
  return booking;
}

export function getCurrentStay(context: Refusing<"NO_SUCH_BOOKING" | "NOT_IN_HOUSE" | "CHANGED">, { bookingId, version }: { bookingId: string; version: number }): Booking {
  const booking = getStay(context, bookingId);
  mustBeCurrent(context, booking, version);
  return booking;
}

/** The booking that someone is in this room with. */
export const occupantOf = (db: Db, roomId: string) =>
  db.prepare("SELECT id FROM bookings WHERE room_id = ? AND status = 'in house'").pluck().get(roomId) as string | undefined;

export const isReady = (db: Db, roomId: string) => ["clean", "inspected"].includes(cleaningOf(db, roomId));

/** Nobody is in the room, and it is clean. Whether its nights are free is asked when they are given. */
export function mustBeReady({ db, refuse }: Refusing<"ROOM_OCCUPIED" | "ROOM_NOT_CLEAN">, roomId: string): void {
  const number = db.prepare("SELECT number FROM rooms WHERE id = ?").pluck().get(roomId);
  if (occupantOf(db, roomId)) throw refuse("ROOM_OCCUPIED", `Someone is still in room ${number}. Choose another room.`, { field: "roomId" });
  if (!isReady(db, roomId)) throw refuse("ROOM_NOT_CLEAN", `Room ${number} is not clean yet. Choose another room.`, { field: "roomId" });
}

/** The time of the last day by which a guest leaves. */
export const timeToLeave = (db: Db, { leavesBy }: Pick<Booking, "leavesBy">): string => leavesBy ?? readHotel(db).details.checkOutTime;

/** When the keys of a stay stop by themselves. */
export const keysEnd = (db: Db, stay: Pick<Booking, "departure" | "leavesBy">): number => timeOn(stay.departure, timeToLeave(db, stay));
