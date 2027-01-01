// Guests who are not to be disturbed, and the checks that they are well.
import crypto from "node:crypto";
import { WELFARE_HOURS, type WELFARE_OUTCOMES } from "@hms/contract/housekeeping/doNotDisturb";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { endEntry } from "./entries.ts";

const WELFARE_MS = WELFARE_HOURS * 60 * 60_000;
type Reporting = Pick<Context, "db" | "now" | "changed">;

export interface Undisturbed {
  bookingId: string;
  roomId: string;
  since: number;
  until: number | null;
  toldAt: number | null;
  /** When someone last saw or heard the guest. */
  seenAt: number | null;
}

/** The longest first. Its time may be up a moment before the job turns it off. */
export const allUndisturbed = (db: Db, now: number) => db.prepare(`
  SELECT d.booking_id AS bookingId, b.room_id AS roomId, d.since, d.until, d.told_at AS toldAt,
         (SELECT max(checked_at) FROM welfare_checks WHERE booking_id = d.booking_id AND outcome <> 'no answer') AS seenAt
  FROM do_not_disturb d JOIN bookings b ON b.id = d.booking_id WHERE d.ended_at IS NULL AND (d.until IS NULL OR d.until > ?) ORDER BY d.since, d.booking_id`).all(now) as Undisturbed[];

export const undisturbedIn = (db: Db, roomId: string, now: number) => allUndisturbed(db, now).find((each) => each.roomId === roomId);

/** When a check fell due, or null. */
export function checkDueAt({ since, seenAt }: Undisturbed, now: number): number | null {
  const dueAt = Math.max(since, seenAt ?? 0) + WELFARE_MS;
  return dueAt <= now ? dueAt : null;
}

/** The room, because a cleaner hears this too and is told no booking. It has no version of its own, so the time is its version. */
const report = ({ now, changed }: Reporting, { bookingId, roomId }: Pick<Undisturbed, "bookingId" | "roomId">, isOn: boolean) =>
  changed({ topic: "doNotDisturb", record: "doNotDisturb", id: roomId, version: now, before: null, after: { bookingId, isOn } });

/** Turned off and on again without anyone seeing the guest, it goes on from when it first began. */
function sinceOf(db: Db, bookingId: string, now: number): number {
  const last = db.prepare(`
    SELECT since, EXISTS (SELECT 1 FROM welfare_checks WHERE booking_id = d.booking_id AND outcome <> 'no answer' AND checked_at >= d.ended_at) AS isSeen
    FROM do_not_disturb d WHERE booking_id = ? ORDER BY rowid DESC LIMIT 1`).get(bookingId) as { since: number; isSeen: 0 | 1 } | undefined;
  return last && !last.isSeen ? last.since : now;
}

/** When it is on already, only its end changes. */
export function turnOn(context: Reporting & Pick<Context, "person">, guest: Pick<Undisturbed, "bookingId" | "roomId">, until: number | null): void {
  const { db, now, person } = context;
  const { bookingId } = guest;
  const { changes } = db.prepare("UPDATE do_not_disturb SET until = ? WHERE booking_id = ? AND ended_at IS NULL").run(until, bookingId);
  if (changes === 0) {
    db.prepare("INSERT INTO do_not_disturb (id, booking_id, since, until, set_by) VALUES (?, ?, ?, ?, ?)").run(crypto.randomUUIDv7(), bookingId, sinceOf(db, bookingId, now), until, person.personId);
  }
  report(context, guest, true);
}

/** `by`: who did it and why. Without it, its time was up or the guest left. */
export function turnOff(context: Reporting, bookingId: string, because: "off" | "left", by: { personId: string; reason: string } | null): void {
  const { db, now } = context;
  const roomId = db.prepare("SELECT room_id FROM bookings WHERE id = ?").pluck().get(bookingId) as string;
  const { changes } = db.prepare("UPDATE do_not_disturb SET ended_at = ?, room_id = ?, ended_by = ?, end_reason = ? WHERE booking_id = ? AND ended_at IS NULL")
    .run(now, roomId, by?.personId ?? null, by?.reason ?? null, bookingId);
  if (changes > 0) report(context, { bookingId, roomId }, false);
  endEntry(context, bookingId, because);
}

/** It went along to another room, so the lists are out of date. */
export function reportMove(context: Reporting, bookingId: string): void {
  const guest = allUndisturbed(context.db, context.now).find((each) => each.bookingId === bookingId);
  if (guest) report(context, guest, true);
}

export function markTold(context: Reporting, guest: Undisturbed): void {
  context.db.prepare("UPDATE do_not_disturb SET told_at = ? WHERE booking_id = ? AND ended_at IS NULL").run(context.now, guest.bookingId);
  report(context, guest, true);
}

/** What was heard of the guest stays out of the audit log. */
export function addCheck({ db, now, person, changed }: Reporting & Pick<Context, "person">, bookingId: string, roomId: string, outcome: (typeof WELFARE_OUTCOMES)[number], note: string): void {
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO welfare_checks (id, booking_id, room_id, outcome, note, checked_at, checked_by) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, bookingId, roomId, outcome, note, now, person.personId);
  changed({ topic: "doNotDisturb", record: "welfareCheck", id, version: 1, before: null, after: { bookingId } });
}
