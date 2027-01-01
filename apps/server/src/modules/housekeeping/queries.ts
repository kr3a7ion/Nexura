import * as cleaning from "@hms/contract/housekeeping/cleaning";
import * as contract from "@hms/contract/housekeeping/doNotDisturb";
import { checkOutDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { answer } from "../../runner/reader.ts";
import { readHotel } from "../settings/public.ts";
import { arrivalsToday, isClosedToday } from "./arrivals.ts";
import { findCleaning, isOwnWork } from "./cleaning.ts";
import { allUndisturbed, checkDueAt } from "./doNotDisturb.ts";
import { needsReview, pageOfEntries, stateOf, usableUntil } from "./entries.ts";
import { allStaff, cleansRooms } from "./staff.ts";

const HELP_SHOWN_MS = 24 * 60 * 60_000;

const numberOf = (db: Db, roomId: string) => db.prepare("SELECT number FROM rooms WHERE id = ?").pluck().get(roomId) as string;
const nameOf = (db: Db, personId: string | null) => (personId === null ? null : db.prepare("SELECT name FROM staff WHERE id = ?").pluck().get(personId) as string);
const guestOf = (db: Db, bookingId: string) => db.prepare("SELECT g.name, b.departure FROM bookings b JOIN guests g ON g.id = b.guest_id WHERE b.id = ?").get(bookingId) as { name: string; departure: string };

/** Of one guest, as cleaning needs it. What they asked for is free text, so a cleaner does not get it. */
const partyFor = (isForCleaner: boolean, { adults, children, requests }: { adults: number; children: number; requests: string }) =>
  ({ adults, children, requests: isForCleaner ? null : requests });

const rooms = answer(cleaning.rooms, (_query, { db, now, person }) => {
  const today = checkOutDay(db, now);
  const isForCleaner = cleansRooms(person);
  const { checkOutTime } = readHotel(db).details;
  const names = new Map(allStaff(db).map(({ id, name }) => [id, name]));
  const undisturbed = new Set(allUndisturbed(db, now).map(({ roomId }) => roomId));
  const arrivals = new Map(arrivalsToday(db, now).map((each) => [each.roomId, each]));
  const inside = new Map((db.prepare("SELECT room_id AS roomId, adults, children, requests, departure, leaves_by AS leavesBy FROM bookings WHERE status = 'in house'")
    .all() as { roomId: string; adults: number; children: number; requests: string; departure: string; leavesBy: string | null }[]).map((each) => [each.roomId, each]));
  const all = db.prepare("SELECT id AS roomId, number, room_type_id AS roomTypeId FROM rooms WHERE removed_at IS NULL ORDER BY floor, length(number), number").all() as { roomId: string; number: string; roomTypeId: string }[];
  return {
    items: all.map((room) => {
      const { roomId } = room;
      const found = findCleaning(db, roomId);
      const guest = inside.get(roomId);
      const arrival = arrivals.get(roomId);
      // Whoever has left has no rooms any more.
      const cleanerName = names.get(found.cleanerId ?? "") ?? null;
      return {
        ...room, state: found.state, version: found.version, changedAt: found.changedAt, note: found.note,
        cleanerId: cleanerName === null ? null : found.cleanerId, cleanerName, isOwnWork: isOwnWork(found, person.personId),
        isClosed: isClosedToday(db, roomId, now), isDoNotDisturb: undisturbed.has(roomId),
        guest: guest ? { ...partyFor(isForCleaner, guest), leavesBy: guest.departure <= today ? guest.leavesBy ?? checkOutTime : null } : null,
        arrival: arrival ? { ...partyFor(isForCleaner, arrival), eta: arrival.eta, isRush: arrival.isRush === 1 && found.state !== "inspected" } : null,
      };
    }),
  };
});

const inspections = answer(cleaning.inspections, ({ limit, after }, { db }) => {
  const rows = db.prepare(`
    SELECT i.id, r.number AS roomNumber, c.name AS cleanedBy, s.name AS inspectedBy, i.inspected_at AS at, i.is_passed AS isPassed, i.failed, i.notes
    FROM inspections i JOIN rooms r ON r.id = i.room_id JOIN staff c ON c.id = i.cleaned_by JOIN staff s ON s.id = i.inspected_by
    WHERE ? = '' OR i.id < ? ORDER BY i.id DESC LIMIT ?`)
    .all(after, after, limit + 1) as { id: string; roomNumber: string; cleanedBy: string; inspectedBy: string; at: number; isPassed: 0 | 1; failed: string; notes: string }[];
  const page = rows.slice(0, limit);
  return { items: page.map((each) => ({ ...each, isPassed: each.isPassed === 1, failed: JSON.parse(each.failed) as string[] })), next: rows.length > limit ? page.at(-1)!.id : null };
});

const staff = answer(cleaning.staff, (_query, { db }) => ({ items: allStaff(db) }));

type Check = { at: number; by: string; outcome: (typeof contract.WELFARE_OUTCOMES)[number]; note: string };

const doNotDisturb = answer(contract.doNotDisturb, (_query, { db, now, person }) => {
  const isForCleaner = cleansRooms(person);
  const checks = db.prepare("SELECT w.checked_at AS at, s.name AS \"by\", w.outcome, w.note FROM welfare_checks w JOIN staff s ON s.id = w.checked_by WHERE w.booking_id = ? ORDER BY w.rowid DESC");
  return {
    items: allUndisturbed(db, now).map((each) => {
      const { name, departure } = guestOf(db, each.bookingId);
      return {
        roomId: each.roomId, roomNumber: numberOf(db, each.roomId), guestName: isForCleaner ? null : name, departure, since: each.since, until: each.until,
        isCheckDue: checkDueAt(each, now) !== null, checks: (checks.all(each.bookingId) as Check[]).map((check) => ({ ...check, note: isForCleaner ? null : check.note })),
      };
    }),
  };
});

const doNotDisturbLog = answer(contract.doNotDisturbLog, ({ limit, after }, { db, person }) => {
  const isForCleaner = cleansRooms(person);
  const rows = db.prepare(`
    SELECT d.id, r.number AS roomNumber, g.name AS guestName, d.since, d.ended_at AS endedAt, s.name AS endedBy, d.end_reason AS reason
    FROM do_not_disturb d JOIN rooms r ON r.id = d.room_id JOIN bookings b ON b.id = d.booking_id JOIN guests g ON g.id = b.guest_id LEFT JOIN staff s ON s.id = d.ended_by
    WHERE d.ended_at IS NOT NULL AND (? = '' OR d.id < ?) ORDER BY d.id DESC LIMIT ?`)
    .all(after, after, limit + 1) as { id: string; roomNumber: string; guestName: string; since: number; endedAt: number; endedBy: string | null; reason: string | null }[];
  const items = rows.slice(0, limit);
  return { items: isForCleaner ? items.map((each) => ({ ...each, guestName: null, reason: null })) : items, next: rows.length > limit ? items.at(-1)!.id : null };
});

const entries = answer(contract.entries, ({ limit, after }, { db, now, person }) => {
  const isForCleaner = cleansRooms(person);
  const all = pageOfEntries(db, { after, limit: limit + 1, personId: isForCleaner ? person.personId : null });
  const page = all.slice(0, limit);
  return {
    items: page.map((entry) => {
      const { id, roomId, why, saw, askedAt, toldAgainAt, approvalId, decidedAt, endedBecause, enteredAt, found, note, recordedAt, reviewedAt, reviewNote } = entry;
      return {
        id, roomId, why, saw, askedAt, toldAgainAt, approvalId, decidedAt, endedBecause, enteredAt, found, note, recordedAt, reviewedAt, reviewNote,
        roomNumber: numberOf(db, roomId), guestName: isForCleaner ? null : guestOf(db, entry.bookingId).name, state: stateOf(entry, now), inDanger: entry.inDanger === 1,
        askedBy: nameOf(db, entry.askedBy)!, decidedBy: nameOf(db, entry.decidedBy), decisionNote: entry.decisionNote ?? "", usableUntil: usableUntil(entry),
        people: [entry.firstPerson, entry.secondPerson].filter((each) => each !== null).map((each) => nameOf(db, each)!),
        recordedBy: nameOf(db, entry.recordedBy), needsReview: needsReview(entry), reviewedBy: nameOf(db, entry.reviewedBy),
      };
    }),
    next: all.length > limit ? page.at(-1)!.id : null,
  };
});

const alerts = answer(contract.alerts, (_query, { db, now }) => {
  const due = allUndisturbed(db, now).map((each) => ({ kind: "check due" as const, roomId: each.roomId, since: checkDueAt(each, now) ?? 0 })).filter(({ since }) => since > 0);
  const inside = db.prepare("SELECT 'danger' AS kind, room_id AS roomId, entered_at AS since FROM room_entries WHERE in_danger = 1 AND found IS NULL AND reviewed_by IS NULL").all();
  const help = db.prepare("SELECT 'needs help' AS kind, room_id AS roomId, recorded_at AS since FROM room_entries WHERE found = 'needs help' AND recorded_at > ?").all(now - HELP_SHOWN_MS);
  return { items: [...inside as { kind: "danger"; roomId: string; since: number }[], ...help as { kind: "needs help"; roomId: string; since: number }[], ...due].map((each) => ({ ...each, roomNumber: numberOf(db, each.roomId) })) };
});

export const housekeepingReaders = [rooms, inspections, staff, doNotDisturb, doNotDisturbLog, entries, alerts];
