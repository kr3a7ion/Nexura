import * as contract from "@hms/contract/frontOffice/reads";
import { checkOutDay, timeOn, workingDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { freeRooms } from "../../kernel/freeRooms.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import { countNights } from "../../kernel/roomCount.ts";
import { answer } from "../../runner/reader.ts";
import { payerNameOf } from "../finance/public.ts";
import { cleaningOf } from "../housekeeping/public.ts";
import { findBooking, summariesOf, type Booking } from "../reservations/public.ts";
import { earlyLeaving, longerStay, nightsAfterMove, nightsInType, totalWith } from "./prices.ts";
import { isReady, occupantOf } from "./stays.ts";

const today = answer(contract.today, (_query, { db, now }) => {
  const [arriving, leaving] = [workingDay(db, now), checkOutDay(db, now)];
  const list = (where: string, ...values: (string | number)[]) => {
    const ids = db.prepare(`SELECT id FROM bookings WHERE ${where} ORDER BY arrival, id`).pluck().all(...values) as string[];
    return summariesOf(db, ids.map((id) => findBooking(db, id)!));
  };
  return {
    workingDay: arriving,
    checkOutDay: leaving,
    arrivals: list("status = 'confirmed' AND arrival <= ?", arriving),
    inHouse: list("status = 'in house'"),
    departed: list("checked_out_at >= ?", timeOn(leaving, "00:00")),
  };
});

const rooms = answer(contract.rooms, (_query, { db, now }) => {
  const night = workingDay(db, now);
  const closed = new Set(db.prepare("SELECT room_id FROM closed_nights WHERE night = ?").pluck().all(night));
  const arriving = new Map(db.prepare(`
    SELECT n.room_id, b.id FROM room_nights n JOIN bookings b ON b.id = n.booking_id
    WHERE n.night = ? AND n.occupies = 1 AND n.room_id IS NOT NULL AND b.status = 'confirmed'`).raw().all(night) as [string, string][]);
  const all = db.prepare("SELECT id AS roomId, number, room_type_id AS roomTypeId FROM rooms WHERE removed_at IS NULL ORDER BY floor, length(number), number")
    .all() as { roomId: string; number: string; roomTypeId: string }[];
  return {
    items: all.map((room) => {
      const cleaning = cleaningOf(db, room.roomId);
      const inside = occupantOf(db, room.roomId);
      const arrival = arriving.get(room.roomId);
      const state: (typeof contract.ROOM_STATES)[number] = inside ? "occupied" : closed.has(room.roomId) ? "closed" : arrival ? "arriving" : cleaning;
      return { ...room, state, cleaning, bookingId: inside ?? arrival ?? null };
    }),
  };
});

/** Rooms of every type that could take all these nights of a booking. Its own room first, if nothing closed it. */
function roomsOn(db: Db, { id, nights }: Booking): { roomId: string; number: string; roomTypeId: string }[] {
  const names = nights.map(({ night }) => night);
  const counts = countNights(db, names[0]!, nightsBetween(names[0]!, addNights(names.at(-1)!, 1)).length).filter(({ night }) => names.includes(night));
  const isClosed = db.prepare("SELECT 1 FROM closed_nights WHERE room_id = ? AND night = ?");
  const own = nights.some(({ night, roomId }) => isClosed.get(roomId, night)) ? [] : db.prepare(`
    SELECT id AS roomId, number, room_type_id AS roomTypeId FROM rooms WHERE id = ?`).all(nights[0]!.roomId) as { roomId: string; number: string; roomTypeId: string }[];
  const types = db.prepare("SELECT id FROM room_types WHERE removed_at IS NULL ORDER BY position, id").pluck().all() as string[];
  const sellable = types.filter((type) => counts.filter(({ roomTypeId }) => roomTypeId === type)
    .every(({ night, free }) => free > 0 || nights.some((each) => each.night === night && each.roomTypeId === type)));
  return [...own, ...sellable.flatMap((roomTypeId) => freeRooms(db, roomTypeId, names).map((room) => ({ ...room, roomTypeId })))];
}

const roomsFor = answer(contract.roomsFor, ({ bookingId }, { db, now }) => {
  const booking = findBooking(db, bookingId);
  const from = workingDay(db, now);
  const nights = booking?.nights.filter(({ night }) => night >= from) ?? [];
  if (!booking || nights.length === 0 || (booking.status !== "confirmed" && booking.status !== "in house")) return { items: [] };
  return {
    items: roomsOn(db, { ...booking, nights }).filter(({ roomId }) => !occupantOf(db, roomId)).map((room) => ({
      ...room, cleaning: cleaningOf(db, room.roomId), isReady: isReady(db, room.roomId),
      totalKobo: totalWith(db, booking, booking.status === "confirmed" ? nightsInType(db, booking, room.roomTypeId, from) : nightsAfterMove(db, booking, room.roomId, from)),
    })),
  };
});

const findStay = (db: Db, bookingId: string) => {
  const booking = findBooking(db, bookingId);
  return booking?.status === "in house" ? booking : undefined;
};

const extendQuote = answer(contract.extendQuote, ({ bookingId, nights, roomId }, { db }) => {
  const stay = findStay(db, bookingId);
  return { quote: stay ? longerStay(db, stay, nights, roomId) : null };
});

const earlyQuote = answer(contract.earlyQuote, ({ bookingId }, { db, now }) => {
  const stay = findStay(db, bookingId);
  const leaving = stay && earlyLeaving(db, stay, now);
  return { quote: leaving ? { ...leaving, feePaidBy: payerNameOf(db, leaving.fee.folioId) } : null };
});

export const frontOfficeReaders = [today, rooms, roomsFor, extendQuote, earlyQuote];
