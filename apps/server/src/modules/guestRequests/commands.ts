import * as contract from "@hms/contract/guestRequests/requests";
import { formatNaira, mulKobo } from "@hms/contract/money";
import crypto from "node:crypto";
import type { AppError } from "../../kernel/appError.ts";
import { calendarDay, timeOn } from "../../kernel/businessDate.ts";
import type { Clock } from "../../kernel/clock.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights } from "../../kernel/nights.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import type { Identity } from "../../runner/access.ts";
import { handle } from "../../runner/handler.ts";
import { addCharge, foliosOf, priceOf } from "../finance/public.ts";
import { addCheck, cleansRooms } from "../housekeeping/public.ts";
import { readHotel } from "../settings/public.ts";
import { addStep, costOf, findRequest, mayHandle, maySee, piecesOf, reportRequest, type GuestRequest, type Writing } from "./requests.ts";

/** The next time that the hotel's clock shows this. */
function nextTime(time: string, now: number): number {
  const today = calendarDay(now);
  const at = timeOn(today, time);
  return at > now ? at : timeOn(addNights(today, 1), time);
}

const addRequest = handle(contract.addRequest, ({ bookingId, kind, quantity, note, time, laundry, totalKobo: told }, context) => {
  const { db, now, clock, person, refuse } = context;
  const stay = db.prepare("SELECT departure FROM bookings WHERE id = ? AND status = 'in house'").get(bookingId) as { departure: string } | undefined;
  if (!stay) throw refuse("NO_GUEST", "Choose a guest who is staying here.");
  if (time !== null && !clock.read().isDaySure) throw refuse("TIME_UNSURE", "The server does not know what time it is, so it can't wait for a time. Confirm the time first, or write this one down.");
  const dueAt = time === null ? now + contract.SOON_MINUTES * 60_000 : nextTime(time, now);
  // Someone who should have left is still here, and can be woken.
  if (time !== null && calendarDay(dueAt) > stay.departure && calendarDay(now) <= stay.departure) throw refuse("AFTER_STAY", "The guest leaves before that time.", { field: "time" });

  const { prices } = readHotel(db).laundry;
  const pieces = laundry.map(({ item, quantity }) => {
    const price = prices.find((each) => each.item === item);
    if (!price) throw refuse("NO_SUCH_PIECE", `${item} is not on the laundry price list.`, { field: "laundry" });
    const piece = { item, quantity, unitKobo: price.priceKobo };
    return { ...piece, vatKobo: priceOf(db, piece).vatKobo };
  });
  const totalKobo = costOf(pieces);
  if (totalKobo !== told) throw refuse("PRICE_CHANGED", `With VAT this comes to ${formatNaira(totalKobo)}. Tell the guest first.`, { details: { totalKobo } });

  const id = crypto.randomUUIDv7();
  const number = `GR-${nextNumber(db, "request").text}`;
  db.prepare(`
    INSERT INTO guest_requests (id, number, booking_id, kind, department, quantity, note, asked_at, asked_by, due_at, has_time)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, number, bookingId, kind, contract.REQUEST_KINDS[kind], quantity, note, now, person.personId, dueAt, time === null ? 0 : 1);
  const add = db.prepare("INSERT INTO laundry_pieces (request_id, item, quantity, unit_kobo, vat_kobo) VALUES (?, ?, ?, ?, ?)");
  for (const piece of pieces) add.run(id, piece.item, piece.quantity, piece.unitKobo, piece.vatKobo);
  reportRequest(context, id, null);
  return { requestId: id, number, dueAt };
});

interface Acting {
  db: Db;
  person: Identity;
  refuse(code: "NO_SUCH_REQUEST" | "CHANGED" | "NOT_YOURS", message: string, extra?: object): AppError;
}

/** As the screen showed it, so the second of two people is told. A closed one is never as an open screen showed it. */
function getOpen({ db, person, refuse }: Acting, { requestId, version }: { requestId: string; version: number }): GuestRequest {
  const request = findRequest(db, requestId);
  if (!request || !maySee(person, request)) throw refuse("NO_SUCH_REQUEST", "There is no such request for you.");
  const { state } = request;
  if (!mayHandle(person.role, request)) throw refuse("NOT_YOURS", "Another department brings this.");
  if (request.version !== version || state === "done" || state === "not done") throw refuse("CHANGED", "Someone else has just changed this request. Look at it again.", { details: { state, version: request.version } });
  return request;
}

const takeRequest = handle(contract.takeRequest, (input, context) => {
  const request = getOpen(context, input);
  if (request.takenBy === context.person.personId) throw context.refuse("ALREADY_YOURS", "You have this request already.");
  return { version: addStep(context, request, "taken") };
});

/** Ticking a call off the evening before would let it pass in silence. While nobody knows the time, whoever phoned is believed. */
function mustBeTime({ now, clock, refuse }: { now: number; clock: Clock; refuse(code: "TOO_EARLY", message: string): AppError }, { dueAt }: GuestRequest): void {
  if (now < dueAt - contract.EARLY_MINUTES * 60_000 && clock.read().isDaySure) throw refuse("TOO_EARLY", "It is not time for this call yet.");
}

/** Each piece is a line on the guest's own bill, also when that is closed: Finance then collects it. */
function chargeLaundry(context: Writing, { id, bookingId }: GuestRequest): void {
  const { db } = context;
  const hasLeft = db.prepare("SELECT 1 FROM bookings WHERE id = ? AND status = 'departed'").get(bookingId) !== undefined;
  const [folio] = foliosOf(db, bookingId);
  for (const { item, quantity, unitKobo, vatKobo } of piecesOf(db, id)) {
    const entryId = addCharge(context, folio, { category: "Laundry", description: `Laundry: ${item}${hasLeft ? ", after check-out" : ""}`, quantity, amountKobo: mulKobo(unitKobo, quantity), vatKobo });
    db.prepare("UPDATE laundry_pieces SET entry_id = ? WHERE request_id = ? AND item = ?").run(entryId, id, item);
  }
}

const finishRequest = handle(contract.finishRequest, (input, context) => {
  const request = getOpen(context, input);
  if (request.kind === "wake-up") {
    mustBeTime(context, request);
    addCheck(context, request.bookingId, request.roomId, "well", "Answered the wake-up call");
  }
  if (request.kind === "laundry") chargeLaundry(context, request);
  addStep(context, request, "done");
  return {};
});

const noteNoAnswer = handle(contract.noteNoAnswer, ({ note, ...shown }, context) => {
  const request = getOpen(context, shown);
  if (request.kind !== "wake-up") throw context.refuse("NOT_A_WAKE_UP", "This is not a wake-up call.");
  mustBeTime(context, request);
  addCheck(context, request.bookingId, request.roomId, "no answer", "Did not answer the wake-up call");
  return { version: addStep(context, request, "no answer", note) };
});

const dropRequest = handle(contract.dropRequest, ({ reason, ...shown }, context) => {
  const request = getOpen(context, shown);
  if (request.kind === "laundry" && cleansRooms(context.person)) throw context.refuse("NOT_YOURS", "The guest pays for laundry, so the front desk or a supervisor drops it.");
  addStep(context, request, "not done", reason);
  return {};
});

export const requestHandlers = [addRequest, takeRequest, finishRequest, noteNoAnswer, dropRequest];
