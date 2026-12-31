import crypto from "node:crypto";
import { GuestContact } from "@hms/contract/guests/guests";
import * as contract from "@hms/contract/reservations/waitlist";
import { dayEnd, withToday } from "../../../kernel/businessDate.ts";
import { dropOffer } from "../../../kernel/heldRooms.ts";
import { addNights, nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { nextNumber } from "../../../kernel/numbers.ts";
import { mustBeOnSale } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { quoteStay, saleProblem } from "../../property/public.ts";
import { mustBeSetUp, placeBooking } from "../newBooking.ts";
import {
  changeEntry, endOffer as end, getCurrentEntry, getEntry, makeOffer, passOn, readEntries, removeEntry, reportEntry, roomsToOffer,
} from "../waitlist.ts";

const HOUR_MS = 60 * 60_000;

const addToWaitlist = handle(contract.addToWaitlist, (input, plain) => {
  const context = withToday(plain);
  const { db, now, person } = context;
  mustBeSetUp(context);
  const { roomTypeId, arrival, nights, isVip, ...entry } = input;
  mustBeOnSale(context, roomTypeId, arrival, addNights(arrival, nights - 1));
  const id = crypto.randomUUIDv7();
  const number = `WL-${String(nextNumber(db, "waitlist")).padStart(3, "0")}`;
  db.prepare(`
    INSERT INTO waitlist (id, number, name, phone, email, is_vip, room_type_id, arrival, departure, source, notes, position, created_at, created_by, updated_at)
    VALUES (@id, @number, @name, @phone, @email, @isVip, @roomTypeId, @arrival, @departure, @source, @notes,
            (SELECT coalesce(max(position), 0) + 1 FROM waitlist), @now, @by, @now)`)
    .run({ ...entry, id, number, isVip: isVip ? 1 : 0, roomTypeId, arrival, departure: addNights(arrival, nights), now, by: person.personId });
  reportEntry(context, id, null);
  return { entryId: id, number };
});

const changeWaitlistEntry = handle(contract.changeWaitlistEntry, ({ version, ...input }, plain) => {
  const context = withToday(plain);
  const { entryId, roomTypeId, arrival, nights, isVip } = input;
  const entry = getCurrentEntry(context, { entryId, version });
  const departure = addNights(arrival, nights);
  if (roomTypeId !== entry.roomTypeId || arrival !== entry.arrival || departure !== entry.departure) {
    if (entry.offer) throw context.refuse("HAS_OFFER", `Room ${entry.offer.number} is kept for these nights. End that offer first.`);
    mustBeOnSale(context, roomTypeId, arrival, addNights(arrival, nights - 1));
  }
  const after = changeEntry(context, entry, () => context.db.prepare(`
    UPDATE waitlist SET name = @name, phone = @phone, email = @email, is_vip = @isVip, room_type_id = @roomTypeId, arrival = @arrival,
      departure = @departure, source = @source, notes = @notes WHERE id = @entryId`).run({ ...input, isVip: isVip ? 1 : 0, departure }));
  return { version: after.version };
});

const moveOnWaitlist = handle(contract.moveOnWaitlist, ({ entryId, beforeId }, context) => {
  const { db } = context;
  const entry = getEntry(context, entryId);
  if (beforeId !== null) getEntry(context, beforeId);
  const ids = readEntries(db).map(({ id }) => id).filter((id) => id !== entryId);
  ids.splice(beforeId === null ? ids.length : ids.indexOf(beforeId), 0, entryId);
  const place = db.prepare("UPDATE waitlist SET position = ? WHERE id = ?");
  ids.forEach((id, i) => place.run(i + 1, id));
  // The entry itself is the same, so an open form for it stays good.
  reportEntry(context, entryId, entry);
  return {};
});

const noteWaitlistCall = handle(contract.noteWaitlistCall, ({ entryId }, plain) => {
  const context = withToday(plain);
  const { db, now } = context;
  const { version } = changeEntry(context, getEntry(context, entryId), () => db.prepare("UPDATE waitlist SET called_at = ? WHERE id = ?").run(now, entryId));
  return { version };
});

const removeFromWaitlist = handle(contract.removeFromWaitlist, (input, plain) => {
  const context = withToday(plain);
  const entry = getCurrentEntry(context, input);
  removeEntry(context, entry);
  if (entry.offer) passOn(context, entry);
  return {};
});

const offerRoom = handle(contract.offerRoom, (input, plain) => {
  const context = withToday(plain);
  const { db, now, today, refuse } = context;
  const entry = getCurrentEntry(context, input);
  const { arrival, departure, roomTypeId, offer } = entry;
  // An offer ends with the day of arrival, so nobody is told a later time.
  const answerBy = Math.min(now + input.hours * HOUR_MS, dayEnd(arrival));
  if (offer?.answerBy) throw refuse("ALREADY_OFFERED", `Room ${offer.number} is already offered to them. Wait for their answer, or end that offer.`);
  if (arrival < today) throw refuse("IN_THE_PAST", `They wanted to arrive on ${sayNight(arrival)}. Ask for new dates.`);
  db.prepare("UPDATE waitlist SET called_at = ? WHERE id = ?").run(now, entry.id);

  if (offer) {
    const { version } = changeEntry(context, entry, () => db.prepare("UPDATE waitlist_offers SET answer_by = ? WHERE id = ?").run(answerBy, offer.id));
    return { version, room: offer.number, answerBy };
  }
  const nights = nightsBetween(arrival, departure);
  const problem = saleProblem(db, roomTypeId, nights, nights.length);
  if (problem) throw refuse("NOT_FOR_SALE", problem);
  const room = roomsToOffer(db, today).get(entry.id);
  if (!room) {
    const isOnlyTheirTurn = roomsToOffer(db, today, [entry]).has(entry.id);
    throw isOnlyTheirTurn
      ? refuse("NOT_THEIR_TURN", "This room goes to someone else on the list first.")
      : refuse("NO_ROOM_LEFT", "No one room is free on all their nights.");
  }
  makeOffer(context, entry, room, answerBy);
  return { version: entry.version + 1, room: room.number, answerBy };
});

const endOffer = handle(contract.endOffer, ({ why, ...which }, plain) => {
  const context = withToday(plain);
  const entry = getCurrentEntry(context, which);
  if (!entry.offer) throw context.refuse("NO_OFFER", "No room is kept for them any more.");
  return { version: end(context, entry, why).version };
});

const bookFromWaitlist = handle(contract.bookFromWaitlist, ({ entryId, version, ...input }, plain) => {
  const context = withToday(plain);
  const { db, refuse } = context;
  const entry = getCurrentEntry(context, { entryId, version });
  // An offer whose time has just run out is still theirs until the server passes it on.
  if (!entry.offer) throw refuse("NO_OFFER", "No room is kept for them any more. Offer them one first.");
  const { name, phone, email, isVip, roomTypeId, arrival, departure, source, offer } = entry;
  const nights = nightsBetween(arrival, departure);
  dropOffer(db, offer.id);
  const booked = placeBooking(context, {
    ...input, guestId: null, guest: GuestContact.parse({ name, phone, email }), isVip, roomTypeId, arrival, nights: nights.length, source,
    rooms: [{ roomId: offer.roomId, from: arrival }],
  }, quoteStay(db, { ratePlanId: input.ratePlanId, roomTypeId, from: arrival, nights: nights.length }, nights), null);
  removeEntry(context, entry);
  return booked;
});

export const waitlistHandlers = [
  addToWaitlist, changeWaitlistEntry, moveOnWaitlist, noteWaitlistCall, removeFromWaitlist, offerRoom, endOffer, bookFromWaitlist,
];
