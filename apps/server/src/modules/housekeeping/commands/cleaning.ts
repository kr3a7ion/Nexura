import * as contract from "@hms/contract/housekeeping/cleaning";
import crypto from "node:crypto";
import type { AppError, Extra } from "../../../kernel/appError.ts";
import type { Db } from "../../../kernel/db.ts";
import { handle } from "../../../runner/handler.ts";
import { arrivalsToday, isClosedToday } from "../arrivals.ts";
import { findCleaning, isOwnWork, makeDirty, saveCleaning, type Cleaning } from "../cleaning.ts";
import { undisturbedIn } from "../doNotDisturb.ts";
import { isCleaner } from "../staff.ts";

type Looking = { db: Db; now: number; refuse(code: "NO_SUCH_ROOM" | "CHANGED", message: string, extra?: Extra): AppError };

/** The room as the screen showed it. */
function getRoom({ db, refuse }: Looking, { roomId, version }: { roomId: string; version: number }): Cleaning & { number: string } {
  const number = db.prepare("SELECT number FROM rooms WHERE id = ? AND removed_at IS NULL").pluck().get(roomId) as string | undefined;
  if (number === undefined) throw refuse("NO_SUCH_ROOM", "There is no such room.");
  const room = findCleaning(db, roomId);
  if (room.version !== version) throw refuse("CHANGED", `Someone else has just changed room ${number}. Look at it again.`, { details: { state: room.state, version: room.version } });
  return { ...room, number };
}

const sayNotNow = (number: string) => `The guest in room ${number} asked not to be disturbed. Come back when they turn it off.`;

const assignRooms = handle(contract.assignRooms, ({ rooms }, context) => {
  const { db, refuse } = context;
  for (const { cleanerId, ...shown } of rooms) {
    const { number } = getRoom(context, shown);
    if (cleanerId !== null && !isCleaner(db, cleanerId)) throw refuse("NOT_A_CLEANER", `Choose someone in Housekeeping who works here for room ${number}.`);
    saveCleaning(context, shown.roomId, { cleanerId });
  }
  return {};
});

const startCleaning = handle(contract.startCleaning, (input, context) => {
  const { db, now, person, refuse } = context;
  const { state, number, workers } = getRoom(context, input);
  if (state !== "dirty") throw refuse("NOT_DIRTY", `Room ${number} is not waiting to be cleaned.`);
  if (undisturbedIn(db, input.roomId, now)) throw refuse("DO_NOT_DISTURB", sayNotNow(number));
  return { version: saveCleaning(context, input.roomId, { state: "cleaning", workers: [...workers, person.personId] }) };
});

const finishCleaning = handle(contract.finishCleaning, (input, context) => {
  const { state, number, workers } = getRoom(context, input);
  if (state !== "cleaning") throw context.refuse("NOT_STARTED", `Nobody is cleaning room ${number}. Start first.`);
  return { version: saveCleaning(context, input.roomId, { state: "clean", note: "", workers: [...workers, context.person.personId], cleanedBy: context.person.personId }) };
});

const inspectRoom = handle(contract.inspectRoom, ({ failed, notes, ...shown }, context) => {
  const { db, now, person, changed, refuse } = context;
  const { roomId } = shown;
  const room = getRoom(context, shown);
  if (room.state !== "clean") throw refuse("NOT_CLEAN", `Room ${room.number} has not been cleaned yet.`);
  if (isOwnWork(room, person.personId)) throw refuse("OWN_WORK", `Room ${room.number} was yours to clean, so someone else inspects it.`);
  if (undisturbedIn(db, roomId, now)) throw refuse("DO_NOT_DISTURB", sayNotNow(room.number));
  const isPassed = contract.CHECKLIST.length - failed.length >= contract.PASS_MARK;
  const id = crypto.randomUUIDv7();
  const cleanedBy = room.cleanedBy!;
  db.prepare("INSERT INTO inspections (id, room_id, cleaned_by, inspected_by, inspected_at, is_passed, failed, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, roomId, cleanedBy, person.personId, now, isPassed ? 1 : 0, JSON.stringify(failed), notes);
  changed({ topic: "rooms", record: "inspection", id, version: 1, before: null, after: { roomId, cleanedBy, isPassed, failed } });
  if (!isPassed) return { isPassed, version: makeDirty(context, roomId, "Clean again: it did not pass inspection") };
  db.prepare("DELETE FROM rushes WHERE room_id = ?").run(roomId);
  return { isPassed, version: saveCleaning(context, roomId, { state: "inspected" }) };
});

const cleanAgain = handle(contract.cleanAgain, ({ note, ...shown }, context) => {
  getRoom(context, shown);
  return { version: makeDirty(context, shown.roomId, note) };
});

const requestRush = handle(contract.requestRush, ({ bookingId }, { db, now, person, changed, refuse }) => {
  const arrival = arrivalsToday(db, now).find((each) => each.bookingId === bookingId);
  if (!arrival) throw refuse("NOT_ARRIVING", "Only the room of a guest who arrives today can be asked for first. Give the guest a room.");
  const { roomId } = arrival;
  if (isClosedToday(db, roomId, now)) throw refuse("ROOM_CLOSED", "That room is closed. Give the guest another room first.");
  if (findCleaning(db, roomId).state === "inspected") throw refuse("ALREADY_READY", "That room is ready.");
  if (arrival.isRush) throw refuse("ALREADY_ASKED", "Housekeeping has been asked for that room.");
  db.prepare("INSERT OR REPLACE INTO rushes (room_id, booking_id, asked_at, asked_by) VALUES (?, ?, ?, ?)").run(roomId, bookingId, now, person.personId);
  changed({ topic: "rooms", record: "rush", id: roomId, version: now, before: null, after: { bookingId } });
  return {};
});

export const cleaningHandlers = [assignRooms, startCleaning, finishCleaning, inspectRoom, cleanAgain, requestRush];
