// The waiting list, and the rooms offered from it (section 4.6).
import crypto from "node:crypto";
import type { WaitlistEntry } from "@hms/contract/reservations/waitlist";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import { freeRooms, type FreeRoom } from "../../kernel/freeRooms.ts";
import { dropOffer, holdForOffer } from "../../kernel/heldRooms.ts";
import { nightsBetween } from "../../kernel/nights.ts";
import { countNights } from "../../kernel/roomCount.ts";
import type { Context } from "../../runner/handler.ts";
import { saleProblem } from "../property/public.ts";
import { withoutDetails } from "../../kernel/privacy.ts";

export interface Offer {
  id: string;
  roomId: string;
  number: string;
  madeAt: number;
  answerBy: number | null;
}

export interface Entry extends Pick<WaitlistEntry,
  "id" | "number" | "version" | "name" | "phone" | "email" | "isVip" | "roomTypeId" | "arrival" | "departure" | "source" | "notes" | "calledAt" | "since" | "lastOffer"> {
  offer: Offer | null;
}
export type OfferEnd = "declined" | "no answer" | "ran out" | "withdrawn";
/** What a job knows too: nobody is signed in then. */
export type Changing = Pick<Context, "db" | "now" | "changed"> & { today: string };

/** Everybody on the list, in its order. */
export function readEntries(db: Db): Entry[] {
  const offers = new Map((db.prepare(`
    SELECT o.entry_id AS entryId, o.id, o.room_id AS roomId, r.number, o.made_at AS madeAt, o.answer_by AS answerBy
    FROM waitlist_offers o JOIN rooms r ON r.id = o.room_id WHERE o.ended_at IS NULL`).all() as (Offer & { entryId: string })[])
    .map(({ entryId, ...offer }) => [entryId, offer]));
  // How the last offer for the same nights and type ended. After a change of dates it is a new wish.
  const rows = db.prepare(`
    SELECT id, number, version, name, phone, email, is_vip AS isVip, room_type_id AS roomTypeId, arrival, departure, source, notes,
           called_at AS calledAt, created_at AS since,
           (SELECT o.ended FROM waitlist_offers o JOIN rooms r ON r.id = o.room_id
            WHERE o.entry_id = w.id AND o.ended <> 'withdrawn' AND o.arrival = w.arrival AND o.departure = w.departure AND r.room_type_id = w.room_type_id
            ORDER BY o.ended_at DESC, o.id DESC LIMIT 1) AS lastOffer
    FROM waitlist w ORDER BY position, id`).all() as (Omit<Entry, "isVip" | "offer"> & { isVip: 0 | 1 })[];
  return rows.map((row) => ({ ...row, isVip: row.isVip === 1, offer: offers.get(row.id) ?? null }));
}

export function getEntry({ db, refuse }: { db: Db; refuse(code: "NO_SUCH_ENTRY", message: string): AppError }, id: string): Entry {
  const entry = readEntries(db).find((each) => each.id === id);
  if (!entry) throw refuse("NO_SUCH_ENTRY", "This guest is no longer on the waiting list.");
  return entry;
}

/** The same, for a form that was opened with this version. */
export function getCurrentEntry(
  context: { db: Db; today: string; refuse(code: "NO_SUCH_ENTRY" | "CHANGED", message: string, extra?: Extra): AppError },
  { entryId, version }: { entryId: string; version: number },
): Entry {
  const entry = getEntry(context, entryId);
  if (entry.version !== version) {
    throw context.refuse("CHANGED", "Someone else changed this entry.", { details: { current: listOf(context.db, context.today).find(({ id }) => id === entryId) } });
  }
  return entry;
}

const recordOf = ({ id: _, version: __, since: ___, ...entry }: Entry, before?: Entry | null) =>
  withoutDetails<Omit<Entry, "id" | "version" | "since">>(entry, ["name", "phone", "email", "notes"], before);

/** The list stays in the hotel, so central gets nothing. */
export function reportEntry({ db, changed }: Pick<Context, "db" | "changed">, id: string, before: Entry | null): Entry | undefined {
  const entry = readEntries(db).find((each) => each.id === id);
  changed({
    topic: "nights", record: "waitlistEntry", id, version: entry?.version ?? before!.version + 1,
    before: before && recordOf(before), after: entry ? recordOf(entry, before) : null,
  });
  return entry;
}

export function changeEntry(context: Changing, before: Entry, write: () => void): Entry {
  write();
  context.db.prepare("UPDATE waitlist SET version = version + 1, updated_at = ? WHERE id = ?").run(context.now, before.id);
  return reportEntry(context, before.id, before)!;
}

const nightsOf = ({ arrival, departure }: Pick<Entry, "arrival" | "departure">) => nightsBetween(arrival, departure);
const overlap = (a: Pick<Entry, "arrival" | "departure">, b: Pick<Entry, "arrival" | "departure">) => a.arrival < b.departure && a.departure > b.arrival;

/**
 * The room each guest without an offer can be offered now. They are served in the order of the list, and those whose
 * last offer came to nothing after everybody else. What one can have, the next can't. Rooms follow each other: two
 * stays that touch but do not overlap can share one.
 */
export function roomsToOffer(db: Db, today: string, entries = readEntries(db)): Map<string, FreeRoom> {
  const given: { entry: Entry; room: FreeRoom }[] = [];
  const inTurn = [...entries.filter(({ lastOffer }) => lastOffer === null), ...entries.filter(({ lastOffer }) => lastOffer !== null)];
  for (const entry of inTurn) {
    const { roomTypeId, arrival, offer } = entry;
    const nights = nightsOf(entry);
    if (offer || arrival < today || saleProblem(db, roomTypeId, nights, nights.length)) continue;
    const rivals = given.filter((each) => each.entry.roomTypeId === roomTypeId && overlap(each.entry, entry));
    const isFull = countNights(db, arrival, nights.length).some((count) => count.roomTypeId === roomTypeId
      && count.free <= rivals.filter(({ entry: { arrival, departure } }) => arrival <= count.night && departure > count.night).length);
    if (isFull) continue;
    const room = freeRooms(db, roomTypeId, nights).find(({ roomId }) => !rivals.some((each) => each.room.roomId === roomId));
    if (room) given.push({ entry, room });
  }
  return new Map(given.map(({ entry, room }) => [entry.id, room]));
}

/** Keeps a room for a guest. With no time to answer yet, nobody has told them. */
export function makeOffer(context: Changing, entry: Entry, room: FreeRoom, answerBy: number | null): void {
  const { db, now, today } = context;
  const id = crypto.randomUUIDv7();
  // Whoever calls this has just found the room free, under the write lock.
  const refuse = (_code: string, message: string) => { throw new Error(message); };
  changeEntry(context, entry, () => {
    db.prepare("INSERT INTO waitlist_offers (id, entry_id, room_id, arrival, departure, made_at, answer_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, entry.id, room.roomId, entry.arrival, entry.departure, now, answerBy);
    holdForOffer({ db, today, refuse }, id, room.roomId, nightsOf(entry));
  });
}

/** Ends the offer an entry has, and passes the room on unless the hotel wants it back. */
export function endOffer(context: Changing, entry: Entry, why: OfferEnd): Entry {
  const { db, now } = context;
  const { id } = entry.offer!;
  const after = changeEntry(context, entry, () => {
    db.prepare("UPDATE waitlist_offers SET ended_at = ?, ended = ? WHERE id = ?").run(now, why, id);
    dropOffer(db, id);
  });
  if (why !== "withdrawn") passOn(context, entry);
  return after;
}

/** Takes an entry off the list. An offer it has goes with it. */
export function removeEntry(context: Changing, entry: Entry): void {
  context.db.prepare("DELETE FROM waitlist WHERE id = ?").run(entry.id);
  reportEntry(context, entry.id, entry);
}

/**
 * Offers a room that came back to one more guest: the next who wants the type on some of these nights and has not
 * had their turn. Their time to answer starts when someone tells them, so a night with nobody at the desk costs
 * nobody their turn. After a day without that, endHolds puts the room on sale.
 */
export function passOn(context: Changing, from: Entry): void {
  const entries = readEntries(context.db);
  const canHave = roomsToOffer(context.db, context.today, entries);
  const next = entries.find((entry) => canHave.has(entry.id) && entry.lastOffer === null
    && entry.roomTypeId === from.roomTypeId && overlap(entry, from));
  if (next) makeOffer(context, next, canHave.get(next.id)!, null);
}

export function listOf(db: Db, today: string): WaitlistEntry[] {
  const entries = readEntries(db);
  const canHave = roomsToOffer(db, today, entries);
  return entries.map(({ offer, ...entry }) => ({
    ...entry,
    nights: nightsOf(entry).length,
    hasPassed: entry.arrival < today,
    offer: offer && { roomId: offer.roomId, number: offer.number, madeAt: offer.madeAt, answerBy: offer.answerBy },
    lastOffer: entry.lastOffer,
    canOffer: canHave.get(entry.id) ?? null,
  }));
}
