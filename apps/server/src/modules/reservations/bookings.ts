// A booking, and its price.
import crypto from "node:crypto";
import type { Kobo } from "@hms/contract/money";
import type { BOOKING_STATUSES, SOURCES } from "@hms/contract/reservations/fields";
import type { BookingSummary } from "@hms/contract/reservations/reads";
import type { Extra as ExtraForSale } from "@hms/contract/settings/hotel";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Part } from "../../kernel/freeRooms.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import type { Context } from "../../runner/handler.ts";
import { moneyOfStays } from "../finance/public.ts";

export interface Night {
  night: string;
  roomTypeId: string;
  roomId: string | null;
  rateKobo: Kobo;
  /** The bill of the group or company that pays for it. Null: the guest's own. */
  billFolioId: string | null;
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
  /** The room the guest is in, or was last in. */
  roomId: string | null;
  checkedInAt: number | null;
  checkedOutAt: number | null;
  /** The time they leave by. Null: the hotel's own. */
  leavesBy: string | null;
  /** Why they did not pay for nights after the departure. */
  overdueReason: string | null;
  /** Not null: the dates were changed too late to cancel for free, and this first-night rate still counts for the fee. */
  lateRateKobo: Kobo | null;
  /** The bill of the group or company that paid for the rooms then. The fee stays theirs. */
  lateFolioId: string | null;
  /** Without the nights that were given back. */
  nights: Night[];
  extras: (ExtraForSale & Pick<Night, "billFolioId"> & { charge: Night["charge"] | "dropped" })[];
}

export function findBooking(db: Db, id: string): Booking | undefined {
  const row = db.prepare(`
    SELECT id, number, version, status, guest_id AS guestId, group_id AS groupId, room_type_id AS roomTypeId, rate_plan_id AS ratePlanId,
           arrival, departure, adults, children, source, eta, requests, room_id AS roomId, checked_in_at AS checkedInAt, checked_out_at AS checkedOutAt,
           leaves_by AS leavesBy, overdue_reason AS overdueReason, late_rate_kobo AS lateRateKobo, late_folio_id AS lateFolioId
    FROM bookings WHERE id = ?`).get(id) as Omit<Booking, "nights" | "extras"> | undefined;
  return row && {
    ...row,
    nights: db.prepare(`
      SELECT night, room_type_id AS roomTypeId, room_id AS roomId, rate_kobo AS rateKobo, bill_folio_id AS billFolioId, charge FROM room_nights
      WHERE booking_id = ? AND charge <> 'dropped' ORDER BY night`).all(id) as Night[],
    extras: db.prepare("SELECT name, price_kobo AS priceKobo, per, bill_folio_id AS billFolioId, charge FROM booking_extras WHERE booking_id = ? ORDER BY position").all(id) as Booking["extras"],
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
  const { overdueReason: _, ...central } = after;
  changed({ topic: "nights", record: "booking", id, version: booking.version, before: before && recordOf(before), after, central });
  return booking;
}

/** Changes something about a booking. Everything goes through here, so nothing is left out of the audit log. */
export function changeBooking(context: Pick<Context, "db" | "now" | "changed">, before: Booking, write: () => void): Booking {
  write();
  context.db.prepare("UPDATE bookings SET version = version + 1, updated_at = ? WHERE id = ?").run(context.now, before.id);
  return reportBooking(context, before.id, before);
}

/** For the next person at the desk. What it says stays out of the audit log. */
export function addBookingNote({ db, now, person, changed }: Pick<Context, "db" | "now" | "person" | "changed">, bookingId: string, text: string): void {
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO booking_notes (id, booking_id, text, created_at, created_by) VALUES (?, ?, ?, ?, ?)").run(id, bookingId, text, now, person.personId);
  changed({ topic: "nights", record: "bookingNote", id, version: 1, before: null, after: { bookingId } });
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

export function summariesOf(db: Db, bookings: readonly Booking[]): BookingSummary[] {
  const guestOf = db.prepare("SELECT name AS guestName, is_vip AS isVip FROM guests WHERE id = ?");
  const money = moneyOfStays(db, bookings.map(({ id }) => id));
  return bookings.map(({ ratePlanId: _, nights, extras: __, lateRateKobo: ___, lateFolioId: ____, ...rest }) => {
    const { guestName, isVip } = guestOf.get(rest.guestId) as { guestName: string; isVip: 0 | 1 };
    const { totalKobo, paidKobo, dueKobo } = money.get(rest.id)!;
    return {
      ...rest,
      guestName,
      isVip: isVip === 1,
      nights: nightsBetween(rest.arrival, rest.departure).length,
      rooms: roomsOf(db, nights),
      totalKobo,
      paidKobo,
      dueKobo,
    };
  });
}

export const summaryOf = (db: Db, booking: Booking): BookingSummary => summariesOf(db, [booking])[0]!;
