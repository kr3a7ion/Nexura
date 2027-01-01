// What guests ask for. A request keeps to the stay, so its room is wherever the guest is now.
import { addKobo, mulKobo } from "@hms/contract/money";
import crypto from "node:crypto";
import { MISSED_MINUTES, type REQUEST_STATES, type REQUEST_STEPS, type RequestKind } from "@hms/contract/guestRequests/requests";
import type { Db } from "../../kernel/db.ts";
import type { Identity } from "../../runner/access.ts";
import type { Context } from "../../runner/handler.ts";
import { cleansRooms } from "../housekeeping/public.ts";

export type Writing = Pick<Context, "db" | "now" | "person" | "changed">;

export interface GuestRequest {
  id: string;
  number: string;
  bookingId: string;
  kind: RequestKind;
  department: "front-office" | "housekeeping";
  quantity: number;
  note: string;
  askedAt: number;
  askedBy: string;
  dueAt: number;
  hasTime: 0 | 1;
  state: (typeof REQUEST_STATES)[number];
  takenBy: string | null;
  toldAt: number | null;
  missedAt: number | null;
  version: number;
  roomId: string;
  roomNumber: string;
  guestName: string;
  /** The cleaner who has the room, if they still work here. */
  cleanerId: string | null;
}

const REQUEST = `
  SELECT q.id, q.number, q.booking_id AS bookingId, q.kind, q.department, q.quantity, q.note, q.asked_at AS askedAt, q.asked_by AS askedBy, q.due_at AS dueAt,
         q.has_time AS hasTime, q.state, q.taken_by AS takenBy, q.told_at AS toldAt, q.missed_at AS missedAt, q.version,
         b.room_id AS roomId, r.number AS roomNumber, g.name AS guestName, s.id AS cleanerId
  FROM guest_requests q JOIN bookings b ON b.id = q.booking_id JOIN rooms r ON r.id = b.room_id JOIN guests g ON g.id = b.guest_id
    LEFT JOIN room_cleaning c ON c.room_id = b.room_id LEFT JOIN staff s ON s.id = c.cleaner_id AND s.left_on IS NULL`;

export const findRequest = (db: Db, id: string) => db.prepare(`${REQUEST} WHERE q.id = ?`).get(id) as GuestRequest | undefined;
/** The most urgent first. */
export const allOpen = (db: Db) => db.prepare(`${REQUEST} WHERE q.state IN ('open', 'taken') ORDER BY q.due_at, q.id`).all() as GuestRequest[];
/** The newest first. */
export const allClosed = (db: Db, after: string) =>
  db.prepare(`${REQUEST} WHERE q.state IN ('done', 'not done') AND (? = '' OR q.id < ?) ORDER BY q.id DESC`).iterate(after, after) as IterableIterator<GuestRequest>;

/** Housekeeping sees its own work. A cleaner sees that of their rooms, of rooms that nobody has, and what they took. */
export function maySee(person: Pick<Identity, "personId" | "role" | "level">, { department, cleanerId, takenBy }: GuestRequest): boolean {
  if (person.role !== "HK") return true;
  if (department !== "housekeeping") return false;
  return !cleansRooms(person) || cleanerId === null || cleanerId === person.personId || takenBy === person.personId;
}

/** The desk and managers can do all of it, as the front desk answers to the guest. */
export const mayHandle = (role: Identity["role"], { department }: GuestRequest): boolean =>
  role === "MGT" || role === "FD" || (role === "HK" && department === "housekeeping");

export const isMissed = ({ dueAt }: GuestRequest, now: number): boolean => dueAt + MISSED_MINUTES * 60_000 <= now;

/** What the guest wrote or said stays out of the audit log, and the request does not leave the hotel. */
export function reportRequest({ db, changed }: Pick<Writing, "db" | "changed">, id: string, before: GuestRequest | null): number {
  const after = findRequest(db, id)!;
  const shown = ({ bookingId, kind, state, takenBy, dueAt }: GuestRequest) => ({ bookingId, kind, state, takenBy, dueAt });
  changed({ topic: "guestRequests", record: "guestRequest", id, version: after.version, before: before && shown(before), after: shown(after) });
  return after.version;
}

/** Writes down what someone did, and returns the new version. */
export function addStep(context: Writing, request: GuestRequest, kind: (typeof REQUEST_STEPS)[number], note = ""): number {
  const { db, now, person } = context;
  db.prepare("INSERT INTO guest_request_steps (id, request_id, kind, done_at, done_by, note) VALUES (?, ?, ?, ?, ?, ?)").run(crypto.randomUUIDv7(), request.id, kind, now, person.personId, note);
  db.prepare("UPDATE guest_requests SET state = ?, taken_by = ?, version = version + 1 WHERE id = ?")
    .run(kind === "no answer" ? request.state : kind, kind === "taken" ? person.personId : request.takenBy, request.id);
  return reportRequest(context, request.id, request);
}

export interface Piece {
  item: string;
  quantity: number;
  unitKobo: number;
  vatKobo: number;
}

export const piecesOf = (db: Db, requestId: string) =>
  db.prepare("SELECT item, quantity, unit_kobo AS unitKobo, vat_kobo AS vatKobo FROM laundry_pieces WHERE request_id = ? ORDER BY item").all(requestId) as Piece[];

/** What the guest was told, and pays whatever the prices and VAT are by then. */
export const costOf = (pieces: readonly Piece[]) => addKobo(0, ...pieces.map(({ quantity, unitKobo, vatKobo }) => addKobo(mulKobo(unitKobo, quantity), vatKobo)));

/** At check-out. Laundry stays open, because it goes on the bill when it comes back. Returns that. */
export function closeRequestsOf(context: Writing, bookingId: string) {
  const own = allOpen(context.db).filter((request) => request.bookingId === bookingId);
  const laundry = own.filter(({ kind }) => kind === "laundry");
  for (const request of own) if (!laundry.includes(request)) addStep(context, request, "not done", "The guest checked out");
  return laundry.map(({ id, number }) => ({ requestId: id, number, totalKobo: costOf(piecesOf(context.db, id)) }));
}

/** The guest is in another room now, so the lists are out of date. */
export function reportMove(context: Writing, bookingId: string): void {
  for (const request of allOpen(context.db)) if (request.bookingId === bookingId) reportRequest(context, request.id, request);
}
