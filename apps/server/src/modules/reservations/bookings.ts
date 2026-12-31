// A booking, and its price.
import { addKobo, mulKobo, type Kobo } from "@hms/contract/money";
import type { BOOKING_STATUSES, SOURCES } from "@hms/contract/reservations/fields";
import type { BookingSummary } from "@hms/contract/reservations/reads";
import type { Extra as ExtraForSale } from "@hms/contract/settings/hotel";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Part } from "../../kernel/freeRooms.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import { vatOn } from "../../kernel/tax.ts";
import type { Context } from "../../runner/handler.ts";
import { billOf } from "../finance/public.ts";

export interface Night {
  night: string;
  roomTypeId: string;
  roomId: string | null;
  rateKobo: Kobo;
  charge: "planned" | "posted";
}

export interface Booking {
  id: string;
  number: string;
  version: number;
  status: (typeof BOOKING_STATUSES)[number];
  guestId: string;
  /** The group they came with. */
  groupId: string | null;
  roomTypeId: string;
  ratePlanId: string;
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  source: (typeof SOURCES)[number];
  eta: string;
  requests: string;
  /** Not null: the dates were changed too late to cancel for free, and this first-night rate still counts for the fee. */
  lateRateKobo: Kobo | null;
  /** Without the nights that were given back. */
  nights: Night[];
  extras: ExtraForSale[];
}

export function findBooking(db: Db, id: string): Booking | undefined {
  const row = db.prepare(`
    SELECT id, number, version, status, guest_id AS guestId, group_id AS groupId, room_type_id AS roomTypeId, rate_plan_id AS ratePlanId,
           arrival, departure, adults, children, source, eta, requests, late_rate_kobo AS lateRateKobo
    FROM bookings WHERE id = ?`).get(id) as Omit<Booking, "nights" | "extras"> | undefined;
  return row && {
    ...row,
    nights: db.prepare(`
      SELECT night, room_type_id AS roomTypeId, room_id AS roomId, rate_kobo AS rateKobo, charge FROM room_nights
      WHERE booking_id = ? AND charge <> 'dropped' ORDER BY night`).all(id) as Night[],
    extras: db.prepare("SELECT name, price_kobo AS priceKobo, per FROM booking_extras WHERE booking_id = ? ORDER BY position").all(id) as ExtraForSale[],
  };
}

type Opening = { db: Db; refuse(code: "NO_SUCH_BOOKING" | "NOT_OPEN", message: string): AppError };

/** A booking whose guest has not arrived, and that has not ended. */
export function getOpenBooking({ db, refuse }: Opening, id: string): Booking {
  const booking = findBooking(db, id);
  if (!booking) throw refuse("NO_SUCH_BOOKING", "There is no such booking.");
  if (booking.status !== "confirmed") throw refuse("NOT_OPEN", "That booking is no longer open.");
  return booking;
}

/** The same, for a form that was opened with this version. */
export function getCurrentBooking(
  context: { db: Db; refuse(code: "NO_SUCH_BOOKING" | "NOT_OPEN" | "CHANGED", message: string, extra?: Extra): AppError },
  { bookingId, version }: { bookingId: string; version: number },
): Booking {
  const booking = getOpenBooking(context, bookingId);
  if (booking.version !== version) {
    throw context.refuse("CHANGED", "Someone else changed this booking.", { details: { current: summaryOf(context.db, booking) } });
  }
  return booking;
}

/** What a guest writes in their own words stays out of the audit log, which can never be cleaned, and out of central. */
const recordOf = ({ id: _, version: __, requests: ___, ...booking }: Booking) => booking;

export function reportBooking({ db, changed }: Pick<Context, "db" | "changed">, id: string, before: Booking | null): Booking {
  const booking = findBooking(db, id)!;
  const after = recordOf(booking);
  changed({ topic: "nights", record: "booking", id, version: booking.version, before: before && recordOf(before), after, central: after });
  return booking;
}

/** Changes something about a booking. Everything goes through here, so nothing is left out of the audit log. */
export function changeBooking(context: Pick<Context, "db" | "now" | "changed">, before: Booking, write: () => void): Booking {
  write();
  context.db.prepare("UPDATE bookings SET version = version + 1, updated_at = ? WHERE id = ?").run(context.now, before.id);
  return reportBooking(context, before.id, before);
}

/** An extra's price for the whole stay. Its tax is that of the day of arrival, when it goes on the bill. */
export function extrasOf(db: Db, { extras, arrival, departure }: Pick<Booking, "extras" | "arrival" | "departure">) {
  const nights = nightsBetween(arrival, departure).length;
  return extras.map(({ name, priceKobo, per }) => {
    const whole = per === "night" ? mulKobo(priceKobo, nights) : priceKobo;
    return { name, priceKobo: whole, vatKobo: vatOn(db, whole, arrival) };
  });
}

/** What is on the bill already, and what will come, with tax. */
export function moneyOf(db: Db, booking: Booking): { totalKobo: Kobo; paidKobo: Kobo } {
  const { postedKobo, paidKobo } = billOf(db, booking.id);
  const toCome = booking.nights.filter(({ charge }) => charge === "planned").flatMap(({ night, rateKobo }) => [rateKobo, vatOn(db, rateKobo, night)]);
  const extras = booking.status === "confirmed" ? extrasOf(db, booking).flatMap(({ priceKobo, vatKobo }) => [priceKobo, vatKobo]) : [];
  return { totalKobo: addKobo(postedKobo, ...toCome, ...extras), paidKobo };
}

/** The rooms of a stay, one after another. */
function roomsOf(db: Db, nights: readonly Night[]): Part[] {
  const numberOf = db.prepare("SELECT number FROM rooms WHERE id = ?").pluck();
  const parts: Part[] = [];
  for (const { night, roomId } of nights) {
    if (roomId === null) continue;
    const last = parts.at(-1);
    if (last?.roomId === roomId && last.until === night) last.until = addNights(night, 1);
    else parts.push({ roomId, number: numberOf.get(roomId) as string, from: night, until: addNights(night, 1) });
  }
  return parts;
}

export function summaryOf(db: Db, booking: Booking): BookingSummary {
  const { ratePlanId: _, nights, extras: __, lateRateKobo: ___, ...rest } = booking;
  const guest = db.prepare("SELECT name AS guestName, is_vip AS isVip FROM guests WHERE id = ?").get(booking.guestId) as
    { guestName: string; isVip: 0 | 1 };
  return {
    ...rest,
    guestName: guest.guestName,
    isVip: guest.isVip === 1,
    nights: nightsBetween(booking.arrival, booking.departure).length,
    rooms: roomsOf(db, nights),
    ...moneyOf(db, booking),
  };
}
