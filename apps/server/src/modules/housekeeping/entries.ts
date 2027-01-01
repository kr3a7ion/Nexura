// Going into a room that is not to be disturbed. The state of an entry is worked out and not stored, so it can't disagree
// with the approval or the clock.
import crypto from "node:crypto";
import { USE_MINUTES, type ENDED_BECAUSE, type ENTRY_REASONS, type ENTRY_STATES, type FOUND } from "@hms/contract/housekeeping/doNotDisturb";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { withdrawRequest } from "../approvals/public.ts";

export type EntryState = (typeof ENTRY_STATES)[number];
type Reporting = Pick<Context, "db" | "now" | "changed">;

export interface Entry {
  id: string;
  bookingId: string;
  roomId: string;
  why: (typeof ENTRY_REASONS)[number] | null;
  saw: string | null;
  askedAt: number;
  askedBy: string;
  approvalId: string | null;
  toldAgainAt: number | null;
  endedBecause: (typeof ENDED_BECAUSE)[number] | null;
  inDanger: 0 | 1;
  enteredAt: number | null;
  enteredBy: string | null;
  firstPerson: string | null;
  secondPerson: string | null;
  found: (typeof FOUND)[number] | null;
  note: string;
  recordedAt: number | null;
  recordedBy: string | null;
  reviewedAt: number | null;
  reviewedBy: string | null;
  reviewNote: string;
  version: number;
  /** Of the approval. */
  answer: string | null;
  decidedAt: number | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

const ENTRY = `
  SELECT e.id, e.booking_id AS bookingId, e.room_id AS roomId, e.why, e.saw, e.asked_at AS askedAt, e.asked_by AS askedBy, e.approval_id AS approvalId,
         e.told_again_at AS toldAgainAt, e.ended_because AS endedBecause, e.in_danger AS inDanger, e.entered_at AS enteredAt, e.entered_by AS enteredBy,
         e.first_person AS firstPerson, e.second_person AS secondPerson, e.found, e.note, e.recorded_at AS recordedAt, e.recorded_by AS recordedBy,
         e.reviewed_at AS reviewedAt, e.reviewed_by AS reviewedBy, e.review_note AS reviewNote, e.version, p.status AS answer, p.decided_at AS decidedAt, p.decided_by AS decidedBy, p.note AS decisionNote
  FROM room_entries e LEFT JOIN approvals p ON p.id = e.approval_id`;

export const findEntry = (db: Db, id: string) => db.prepare(`${ENTRY} WHERE e.id = ?`).get(id) as Entry | undefined;
export const entryOfApproval = (db: Db, approvalId: string) => db.prepare(`${ENTRY} WHERE e.approval_id = ?`).get(approvalId) as Entry | undefined;
/** The latest for this guest, whatever became of it. */
export const latestEntry = (db: Db, bookingId: string) => db.prepare(`${ENTRY} WHERE e.booking_id = ? ORDER BY e.rowid DESC LIMIT 1`).get(bookingId) as Entry | undefined;
/** Nobody has gone in, and nothing has ended it. The time may have. */
export const openEntries = (db: Db) =>
  db.prepare(`${ENTRY} WHERE e.entered_at IS NULL AND e.ended_because IS NULL AND p.status IN ('waiting', 'approved')`).all() as Entry[];
/** The newest first. With `personId`, only those that this person took part in. */
export const pageOfEntries = (db: Db, { after, limit, personId }: { after: string; limit: number; personId: string | null }) => db.prepare(`${ENTRY}
  WHERE (@after = '' OR e.id < @after) AND (@personId IS NULL OR @personId IN (e.asked_by, e.entered_by, e.first_person, e.second_person, e.recorded_by))
  ORDER BY e.id DESC LIMIT @limit`).all({ after, limit, personId }) as Entry[];

/** When an approval ends that nobody used. */
export const usableUntil = ({ answer, decidedAt }: Entry): number | null => (answer === "approved" ? decidedAt! + USE_MINUTES * 60_000 : null);

export function stateOf(entry: Entry, now: number): EntryState {
  if (entry.found !== null) return "recorded";
  if (entry.reviewedBy !== null) return "not recorded";
  if (entry.enteredAt !== null) return "inside";
  if (entry.endedBecause !== null) return "ended";
  if (entry.answer === "waiting" || entry.answer === "declined") return entry.answer;
  const until = usableUntil(entry);
  return until !== null && until > now ? "approved" : "ended";
}

export const isOpen = (entry: Entry, now: number): boolean => ["waiting", "approved", "inside"].includes(stateOf(entry, now));

/** Nobody said yes to it, or whoever did went in. It does not wait for the finding, or an entry that nobody records would never be looked at. */
export const needsReview = ({ inDanger, enteredAt, decidedBy, firstPerson, secondPerson, reviewedBy }: Entry): boolean =>
  enteredAt !== null && reviewedBy === null && (inDanger === 1 || decidedBy === firstPerson || decidedBy === secondPerson);

/** Whether this person asked to go in since then, and no manager said yes. Taking the request back does not count as a yes. */
export const askedInVain = (db: Db, bookingId: string, personId: string, since: number): boolean => db.prepare(`
  SELECT 1 FROM room_entries e JOIN approvals p ON p.id = e.approval_id
  WHERE e.booking_id = ? AND e.asked_by = ? AND e.asked_at >= ? AND (p.status IN ('waiting', 'declined') OR e.ended_because = 'cancelled')`).get(bookingId, personId, since) !== undefined;

/** What staff saw and found is about a guest, so the audit log does not have it, and it does not leave the hotel. */
function report({ db, now, changed }: Reporting, id: string, before: Entry | null): void {
  const after = findEntry(db, id)!;
  const shown = (entry: Entry) => ({ bookingId: entry.bookingId, roomId: entry.roomId, state: stateOf(entry, now), inDanger: entry.inDanger === 1, endedBecause: entry.endedBecause, reviewedBy: entry.reviewedBy });
  changed({ topic: "doNotDisturb", record: "roomEntry", id, version: after.version, before: before && shown(before), after: shown(after) });
}

const COLUMNS = {
  toldAgainAt: "told_again_at", endedBecause: "ended_because", inDanger: "in_danger", enteredAt: "entered_at", enteredBy: "entered_by", firstPerson: "first_person",
  secondPerson: "second_person", found: "found", note: "note", recordedAt: "recorded_at", recordedBy: "recorded_by", reviewedAt: "reviewed_at", reviewedBy: "reviewed_by", reviewNote: "review_note",
} as const;

export function changeEntry(context: Reporting, before: Entry, change: Partial<Pick<Entry, keyof typeof COLUMNS>>): void {
  const sets = Object.keys(change).map((field) => `${COLUMNS[field as keyof typeof COLUMNS]} = @${field}`);
  context.db.prepare(`UPDATE room_entries SET ${sets.join(", ")}, version = version + 1 WHERE id = @id`).run({ ...change, id: before.id });
  report(context, before.id, before);
}

export function addEntry(context: Reporting & Pick<Context, "person">, entry: Pick<Entry, "bookingId" | "roomId" | "why" | "saw" | "approvalId" | "inDanger" | "enteredAt">): string {
  const { db, now, person } = context;
  const id = crypto.randomUUIDv7();
  db.prepare(`
    INSERT INTO room_entries (id, booking_id, room_id, why, saw, asked_at, asked_by, approval_id, in_danger, entered_at, entered_by)
    VALUES (@id, @bookingId, @roomId, @why, @saw, @now, @by, @approvalId, @inDanger, @enteredAt, @enteredBy)`)
    .run({ ...entry, id, now, by: person.personId, enteredBy: entry.enteredAt === null ? null : person.personId });
  report(context, id, null);
  return id;
}

/** Ends what nobody has used yet. Whoever is inside still has to say what they found. */
export function end(context: Reporting, entry: Entry, because: NonNullable<Entry["endedBecause"]>): void {
  if (entry.answer === "waiting") withdrawRequest(context, entry.approvalId!);
  changeEntry(context, entry, { endedBecause: because });
}

export function endEntry(context: Reporting, bookingId: string, because: NonNullable<Entry["endedBecause"]>): void {
  for (const entry of openEntries(context.db)) if (entry.bookingId === bookingId) end(context, entry, because);
}
