import * as contract from "@hms/contract/guestRequests/requests";
import type { z } from "zod";
import type { Db } from "../../kernel/db.ts";
import { answer, type ReadContext } from "../../runner/reader.ts";
import { allUndisturbed, cleansRooms } from "../housekeeping/public.ts";
import { allClosed, allOpen, costOf, isMissed, maySee, piecesOf, type GuestRequest } from "./requests.ts";

type Shown = z.output<typeof contract.openRequests.result>["items"][number];

const nameOf = (db: Db, personId: string) => db.prepare("SELECT name FROM staff WHERE id = ?").pluck().get(personId) as string;

function show({ db, now, person }: ReadContext): (request: GuestRequest) => Shown {
  const isForCleaner = cleansRooms(person);
  const undisturbed = new Set(allUndisturbed(db, now).map(({ bookingId }) => bookingId));
  const stepsOf = db.prepare("SELECT p.kind, p.done_at AS at, s.name AS \"by\", p.note FROM guest_request_steps p JOIN staff s ON s.id = p.done_by WHERE p.request_id = ? ORDER BY p.rowid");
  return (request) => {
    const { id, number, version, bookingId, guestName, roomNumber, kind, department, quantity, note, askedAt, askedBy, dueAt, hasTime, state, takenBy } = request;
    const pieces = piecesOf(db, id);
    const steps = stepsOf.all(id) as Shown["steps"];
    return {
      id, number, version, roomNumber, kind, department, askedAt, dueAt, state, quantity, note: isForCleaner ? null : note, hasTime: hasTime === 1,
      bookingId: isForCleaner ? null : bookingId, guestName: isForCleaner ? null : guestName, isDoNotDisturb: undisturbed.has(bookingId),
      laundry: pieces.map(({ item, quantity }) => ({ item, quantity })),
      totalKobo: isForCleaner || pieces.length === 0 ? null : costOf(pieces),
      askedBy: nameOf(db, askedBy), takenBy: takenBy && nameOf(db, takenBy), steps: isForCleaner ? steps.map((step) => ({ ...step, note: null })) : steps,
    };
  };
}

const openRequests = answer(contract.openRequests, ({ bookingId }, context) => ({
  items: allOpen(context.db).filter((request) => maySee(context.person, request) && (bookingId === undefined || request.bookingId === bookingId)).map(show(context)),
}));

const closedRequests = answer(contract.closedRequests, ({ limit, after }, context) => {
  const { person } = context;
  const isMine = ({ takenBy }: GuestRequest) => !cleansRooms(person) || takenBy === person.personId;
  const seen: GuestRequest[] = [];
  for (const request of allClosed(context.db, after)) {
    if (isMine(request) && maySee(person, request)) seen.push(request);
    if (seen.length > limit) break;
  }
  const page = seen.slice(0, limit);
  return { items: page.map(show(context)), next: seen.length > limit ? page.at(-1)!.id : null };
});

const wakeUps = answer(contract.wakeUps, (_query, { db, now, clock, person }) => {
  const isTimeUnsure = !clock.read().isDaySure;
  const undisturbed = new Set(allUndisturbed(db, now).map(({ bookingId }) => bookingId));
  const triesOf = db.prepare("SELECT count(*) FROM guest_request_steps WHERE request_id = ? AND kind = 'no answer'").pluck();
  const calls = allOpen(db).filter((request) => request.kind === "wake-up" && maySee(person, request) && (isTimeUnsure || request.dueAt <= now));
  return {
    isTimeUnsure,
    items: calls.map((request) => {
      const { id, version, roomNumber, guestName, dueAt, note, bookingId } = request;
      return { requestId: id, version, roomNumber, guestName, dueAt, note, isMissed: isMissed(request, now), noAnswers: triesOf.get(id) as number, isDoNotDisturb: undisturbed.has(bookingId) };
    }),
  };
});

export const requestReaders = [openRequests, closedRequests, wakeUps];
