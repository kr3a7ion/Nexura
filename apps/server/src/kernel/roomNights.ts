// Every change to who holds which room, on which night (section 4.6). Each function changes all its
// rows or none, and runs under the write lock, so of two desks after the last room, one gets it.
import type { ROOM_REFUSALS } from "@hms/contract/property/closures";
import { NIGHTS_AHEAD } from "@hms/contract/property/fields";
import type { AppError, Extra } from "./appError.ts";
import type { Db } from "./db.ts";
import { freeRooms, shareRooms } from "./freeRooms.ts";
import { addNights, nightsBetween, sayNight, sayNights } from "./nights.ts";
import { countNights } from "./roomCount.ts";
import { immediateTransaction } from "./tx.ts";

export interface RoomContext<Code extends string = keyof typeof ROOM_REFUSALS> {
  db: Db;
  /** The working day (section 4.4). */
  today: string;
  refuse(code: Code, message: string, extra?: Extra): AppError;
}

interface Row {
  night: string;
  roomTypeId: string;
  roomId: string | null;
}

const isOverBy = (free: number) => Math.max(0, -free);

/**
 * Runs `write`, and undoes it if a room type is then more overbooked on some night than it was before.
 * Looking afterwards covers every way to take a room, and a swap may still use the rooms it gives back.
 * `wanted` is how many rooms of a type were asked for, to say how many of them there are.
 */
export function withoutOverbooking(
  { db, refuse }: RoomContext<"NO_ROOM_LEFT">, nights: readonly string[], write: () => void, wanted: (roomTypeId: string) => number = () => 1,
): void {
  const from = nights[0]!;
  const span = nightsBetween(from, addNights(nights.at(-1)!, 1)).length;
  immediateTransaction(db, () => {
    const before = countNights(db, from, span);
    write();
    const over = countNights(db, from, span)
      .map(({ night, roomTypeId, free }, i) => ({ night, roomTypeId, missing: isOverBy(free) - isOverBy(before[i]!.free) }))
      .filter(({ missing }) => missing > 0);
    if (over.length === 0) return;
    const { roomTypeId } = over[0]!;
    const short = over.filter((each) => each.roomTypeId === roomTypeId);
    const full = short.map(({ night }) => night);
    const left = wanted(roomTypeId) - Math.max(...short.map(({ missing }) => missing));
    const name = db.prepare("SELECT name FROM room_types WHERE id = ?").pluck().get(roomTypeId) as string;
    throw refuse("NO_ROOM_LEFT", `${left > 0 ? `Only ${left}` : "No"} ${name} rooms are free on ${sayNights(full)}.`, { details: { roomTypeId, nights: full } });
  });
}

/** Refuses a room that is closed, held or offered on one of these nights, unless this booking holds it. Returns its type. */
export function mustBeFree({ db, refuse }: RoomContext, roomId: string, nights: readonly string[], bookingId: string): string {
  const room = db.prepare("SELECT number, room_type_id AS roomTypeId FROM rooms WHERE id = ? AND removed_at IS NULL").get(roomId) as
    { number: string; roomTypeId: string } | undefined;
  if (!room) throw refuse("NO_SUCH_ROOM", "There is no such room.");
  const { number, roomTypeId } = room;
  const span = [nights[0], nights.at(-1)];
  const isOurs = (night: string) => nights.includes(night);

  const closed = (db.prepare("SELECT DISTINCT night FROM closed_nights WHERE room_id = ? AND night BETWEEN ? AND ? ORDER BY night")
    .pluck().all(roomId, ...span) as string[]).filter(isOurs);
  const held = (db.prepare(`
    SELECT night FROM room_nights WHERE room_id = ? AND occupies = 1 AND booking_id <> ? AND night BETWEEN ? AND ?
    UNION SELECT night FROM offered_nights WHERE room_id = ? AND night BETWEEN ? AND ? ORDER BY night`)
    .pluck().all(roomId, bookingId, ...span, roomId, ...span) as string[]).filter(isOurs);
  if (closed.length > 0 || held.length > 0) {
    const [code, what, on] = closed.length > 0 ? ["ROOM_CLOSED", "closed", closed] as const : ["ROOM_TAKEN", "taken", held] as const;
    throw refuse(code, `Room ${number} is ${what} on ${sayNights(on)}. Choose another room.`, {
      details: { nights: on, freeRooms: freeRooms(db, roomTypeId, nights) },
    });
  }
  return roomTypeId;
}

/** Refuses nights that have passed or are too far ahead, and a room type the hotel does not have. */
export function mustBeOnSale(
  { db, today, refuse }: RoomContext<"IN_THE_PAST" | "TOO_FAR_AHEAD" | "NO_SUCH_ROOM_TYPE">, roomTypeId: string, first: string, last: string,
): void {
  if (first < today) throw refuse("IN_THE_PAST", `The first night can't be before ${sayNight(today)}.`);
  if (last >= addNights(today, NIGHTS_AHEAD)) throw refuse("TOO_FAR_AHEAD", `The hotel takes bookings for the next ${NIGHTS_AHEAD} nights.`);
  if (!db.prepare("SELECT 1 FROM room_types WHERE id = ? AND removed_at IS NULL").get(roomTypeId)) {
    throw refuse("NO_SUCH_ROOM_TYPE", "There is no such room type.");
  }
}

export interface NightToHold {
  night: string;
  rateKobo: number;
  /** Null when the room is given later. */
  roomId: string | null;
  /** The bill of the group that pays for it. Without one it goes on the booking's own. */
  billFolioId?: string | null;
}

/**
 * Holds nights for a booking, new or longer. Nights in different rooms are a split stay, which the guest
 * agreed to. A dropped night of this booking comes back at the new rate.
 */
export function holdNights(context: RoomContext, booking: { bookingId: string; roomTypeId: string; nights: readonly NightToHold[] }): void {
  const { db } = context;
  const { bookingId, roomTypeId } = booking;
  const nights = booking.nights.toSorted((a, b) => (a.night < b.night ? -1 : 1));
  if (nights.length === 0) throw new Error("A booking needs a night.");
  mustBeOnSale(context, roomTypeId, nights[0]!.night, nights.at(-1)!.night);

  withoutOverbooking(context, nights.map(({ night }) => night), () => {
    const held = db.prepare("SELECT night, room_id AS roomId FROM room_nights WHERE booking_id = ? AND occupies = 1 AND night >= ? ORDER BY night")
      .all(bookingId, context.today) as Pick<Row, "night" | "roomId">[];
    // Otherwise nobody would have checked that the nights with no room fit the ones that have one.
    if (new Set([...held, ...nights].map(({ roomId }) => roomId === null)).size > 1) {
      throw new Error(`Booking ${bookingId} can't have some nights with a room and some without.`);
    }
    const byRoom = [...Map.groupBy(nights, ({ roomId }) => roomId)].map(([roomId, inRoom]) => ({ roomId, nights: inRoom.map(({ night }) => night) }));
    const typeOf = new Map<string | null, string>([[null, roomTypeId]]);
    for (const { roomId, nights } of byRoom) {
      if (roomId === null) mustFitOneRoom(context, roomTypeId, [...new Set([...held.map(({ night }) => night), ...nights])].sort());
      else typeOf.set(roomId, mustBeFree(context, roomId, nights, bookingId));
    }
    const hold = db.prepare(`
      INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, bill_folio_id, occupies, charge)
      VALUES (@bookingId, @night, @roomTypeId, @roomId, @rateKobo, @billFolioId, 1, 'planned')
      ON CONFLICT (booking_id, night) DO UPDATE SET room_type_id = excluded.room_type_id, room_id = excluded.room_id,
        rate_kobo = excluded.rate_kobo, bill_folio_id = excluded.bill_folio_id, occupies = 1, charge = 'planned' WHERE charge = 'dropped'`);
    for (const { night, roomId, rateKobo, billFolioId = null } of nights) {
      const { changes } = hold.run({ bookingId, night, roomTypeId: typeOf.get(roomId), roomId, rateKobo, billFolioId });
      if (changes === 0) throw new Error(`Booking ${bookingId} already has the night of ${night}.`);
    }
  });
}

/** A booking with no room yet is refused when no single room could take it all. The desk may choose the split. */
function mustFitOneRoom({ db, refuse }: RoomContext, roomTypeId: string, nights: readonly string[]): void {
  const split = shareRooms(db, roomTypeId, nights);
  // Null: some night has no room at all, and the count says so better.
  if (split === null || split.length === 1) return;
  const words = split.map(({ number, from }) => `${number} from ${sayNight(from)}`).join(", ");
  throw refuse("NO_SINGLE_ROOM", `No one room is free for the whole stay. The guest would have to move: ${words}.`, { details: { split } });
}

/** The nights a booking still holds, from the working day on. */
function heldNights({ db, today, refuse }: RoomContext, bookingId: string): Row[] {
  const rows = db.prepare(`
    SELECT night, room_type_id AS roomTypeId, room_id AS roomId FROM room_nights
    WHERE booking_id = ? AND occupies = 1 AND night >= ? ORDER BY night`).all(bookingId, today) as Row[];
  if (rows.length === 0) throw refuse("NO_NIGHTS_LEFT", "There are no nights left to change. Extend the stay first.");
  return rows;
}

function placeIn(context: RoomContext, bookingId: string, nights: readonly string[], roomId: string): void {
  const roomTypeId = mustBeFree(context, roomId, nights, bookingId);
  const place = context.db.prepare("UPDATE room_nights SET room_id = ?, room_type_id = ? WHERE booking_id = ? AND night = ?");
  for (const night of nights) place.run(roomId, roomTypeId, bookingId, night);
}

/**
 * Gives a booking its room, or moves the guest. Nights already slept keep their room, and all keep their rate.
 * More than one room is a split stay, which the guest agreed to.
 */
export function giveRoom(context: RoomContext, bookingId: string, roomOn: string | ((night: string) => string)): void {
  immediateTransaction(context.db, () => {
    const nights = heldNights(context, bookingId).map(({ night }) => night);
    const byRoom = Map.groupBy(nights, (night) => (typeof roomOn === "string" ? roomOn : roomOn(night)));
    withoutOverbooking(context, nights, () => {
      for (const [roomId, inRoom] of byRoom) placeIn(context, bookingId, inRoom, roomId);
    });
  });
}

interface Held {
  bookingId: string;
  roomId: string;
  nights: string[];
}

/** Exchanges the rooms of two bookings. Each must have one room for the rest of its nights. */
export function swapRooms(context: RoomContext, one: string, other: string): void {
  const { db, today, refuse } = context;
  immediateTransaction(db, () => {
    const [first, second] = [one, other].map((bookingId) => {
      const rows = heldNights(context, bookingId);
      const [roomId, ...more] = new Set(rows.map((row) => row.roomId));
      if (!roomId || more.length > 0) throw refuse("NOT_ONE_ROOM", "Give each booking one room for all its nights first.");
      return { bookingId, roomId, nights: rows.map(({ night }) => night) };
    }) as [Held, Held];
    withoutOverbooking(context, [...new Set([...first.nights, ...second.nights])].sort(), () => {
      // Both rooms are let go first: the index refuses two bookings in one room, also for a moment.
      db.prepare("UPDATE room_nights SET room_id = NULL WHERE booking_id IN (?, ?) AND occupies = 1 AND night >= ?").run(one, other, today);
      placeIn(context, first.bookingId, first.nights, second.roomId);
      placeIn(context, second.bookingId, second.nights, first.roomId);
    });
  });
}

export interface Ended {
  /** Nights to put on the bill now. */
  posted: string[];
  /** Nights the guest does not use or pay for. */
  dropped: string[];
}

/**
 * The nights a guest in the house has to pay and that are not on a bill yet: those before the check-out day, and the
 * first one, also when the guest leaves on the day of arrival.
 */
export const owedNights = (db: Db, bookingId: string, leavingOn: string) => db.prepare(`
  SELECT night FROM room_nights WHERE booking_id = @bookingId AND charge = 'planned'
    AND (night < @leavingOn OR night = (SELECT min(night) FROM room_nights WHERE booking_id = @bookingId AND charge <> 'dropped'))
  ORDER BY night`).pluck().all({ bookingId, leavingOn }) as string[];

/**
 * Ends a stay, on the due day or before. `leavingOn` is the check-out day, which changes at midnight
 * (section 4.4). Nights before it are owed. So is the first night, also when the guest leaves the same day.
 */
export function endStay({ db, today }: Pick<RoomContext, "db" | "today">, bookingId: string, leavingOn: string): Ended {
  return immediateTransaction(db, () => {
    const posted = owedNights(db, bookingId, leavingOn);
    const planned = db.prepare("SELECT night FROM room_nights WHERE booking_id = ? AND charge = 'planned' ORDER BY night")
      .pluck().all(bookingId) as string[];
    const isOwed = (night: string) => posted.includes(night);
    const update = db.prepare("UPDATE room_nights SET charge = ? WHERE booking_id = ? AND night = ?");
    for (const night of planned) update.run(isOwed(night) ? "posted" : "dropped", bookingId, night);
    // Whatever is still being sold is on sale again, also a night the guest has paid for.
    db.prepare("UPDATE room_nights SET occupies = 0 WHERE booking_id = ? AND night >= ?").run(bookingId, today);
    return { posted, dropped: planned.filter((night) => !isOwed(night)) };
  });
}

/** Gives back the nights not yet on the bill, from one night until another: a cancelled, missed or changed booking. */
export function dropNights(db: Db, bookingId: string, from: string, until = "9999-12-31"): string[] {
  const nights = db.prepare(`
    UPDATE room_nights SET charge = 'dropped', occupies = 0 WHERE booking_id = ? AND night >= ? AND night < ? AND charge = 'planned' RETURNING night`)
    .pluck().all(bookingId, from, until) as string[];
  return nights.sort();
}

export interface Hit {
  bookingId: string;
  nights: string[];
  hasRoom: boolean;
}

/**
 * The bookings a closure leaves in trouble, from the working day on: those in the room, and those with
 * no room yet on nights when the type is overbooked, because one of them will find none.
 */
export function hitsOf(db: Db, closureId: string, today: string): Hit[] {
  const rows = db.prepare(`
    SELECT n.booking_id AS bookingId, n.night, n.room_type_id AS roomTypeId, n.room_id AS roomId
    FROM closed_nights c JOIN rooms r ON r.id = c.room_id
      JOIN room_nights n ON n.night = c.night AND n.occupies = 1
        AND (n.room_id = c.room_id OR (n.room_id IS NULL AND n.room_type_id = r.room_type_id))
    WHERE c.closure_id = ? AND c.night >= ? ORDER BY n.night, n.booking_id`).all(closureId, today) as (Row & { bookingId: string })[];
  if (rows.length === 0) return [];
  const span = nightsBetween(rows[0]!.night, addNights(rows.at(-1)!.night, 1)).length;
  const over = new Set(countNights(db, rows[0]!.night, span).filter(({ free }) => free < 0).map(({ night, roomTypeId }) => night + roomTypeId));
  const hit = rows.filter(({ night, roomTypeId, roomId }) => roomId !== null || over.has(night + roomTypeId));
  return [...Map.groupBy(hit, ({ bookingId }) => bookingId)].map(([bookingId, nights]) => (
    { bookingId, nights: nights.map(({ night }) => night), hasRoom: nights[0]!.roomId !== null }));
}
