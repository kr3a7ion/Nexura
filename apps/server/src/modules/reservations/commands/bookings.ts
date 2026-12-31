import * as contract from "@hms/contract/reservations/bookings";
import { workingDay } from "../../../kernel/businessDate.ts";
import { addNights, nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { dropNights, giveRoom, holdNights, swapRooms as swapNights } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { quoteStay, shortStayProblem } from "../../property/public.ts";
import { changeBooking as change, getCurrentBooking, moneyOf, type Booking } from "../bookings.ts";
import { lateRateAfterMove } from "../endings.ts";
import { quoteInGroup } from "../groups.ts";
import { mustCost, mustFitIn, placeBooking, roomFinder } from "../newBooking.ts";

const createBooking = handle(contract.createBooking, (input, context) => {
  const { ratePlanId, roomTypeId, arrival, nights } = input;
  return placeBooking(context, input, quoteStay(context.db, { ratePlanId, roomTypeId, from: arrival, nights }), null);
});

const changeBooking = handle(contract.changeBooking, (input, context) => {
  const booking = getCurrentBooking(context, input);
  mustFitIn(context, booking.roomTypeId, input);
  const { bookingId, adults, children, source, eta, requests } = input;
  const { version } = change(context, booking, () => context.db.prepare(`
    UPDATE bookings SET adults = ?, children = ?, source = ?, eta = ?, requests = ? WHERE id = ?`).run(adults, children, source, eta, requests, bookingId));
  return { version };
});

const changeDates = handle(contract.changeDates, (input, context) => {
  const { db, now, refuse } = context;
  const { bookingId, arrival, ratePlanId, rooms } = input;
  const booking = getCurrentBooking(context, input);
  const { roomTypeId, groupId, nights: held } = booking;
  const departure = addNights(arrival, input.nights);
  const today = workingDay(db, now);
  // A guest who is late may still stay less long, so an arrival that has passed is no reason to refuse.
  if (departure <= today) throw refuse("IN_THE_PAST", `The guest can't leave before ${sayNight(addNights(today, 1))}. Cancel the booking, or mark a no-show.`);
  const isHeld = (night: string) => held.some((each) => each.night === night);
  const wanted = nightsBetween(arrival, departure);
  const added = wanted.filter((night) => !isHeld(night));
  // Otherwise a guest could book three nights, and then keep one.
  const tooShort = wanted.length < held.length ? shortStayProblem(db, roomTypeId, wanted, wanted.length) : null;
  if (tooShort) throw refuse("NOT_FOR_SALE", tooShort);

  const after = change(context, booking, () => {
    dropNights(db, bookingId, booking.arrival, arrival);
    dropNights(db, bookingId, departure);
    db.prepare("UPDATE bookings SET arrival = ?, departure = ?, late_rate_kobo = ? WHERE id = ?")
      .run(arrival, departure, lateRateAfterMove(db, booking, now), bookingId);
    if (added.length === 0) return;

    const stay = { ratePlanId, roomTypeId, from: arrival, nights: input.nights };
    const heldNights = held.map(({ night }) => night);
    const quote = groupId === null ? quoteStay(db, stay, heldNights) : quoteInGroup(db, groupId, stay, heldNights);
    if (quote.problem) throw refuse("NOT_FOR_SALE", quote.problem);
    const [first, last] = [held[0]!, held.at(-1)!];
    if (rooms.length > 0 && first.roomId === null && added.length < input.nights) {
      throw refuse("NOT_ONE_ROOM", "Give the booking a room for the nights it has first.");
    }
    const roomOn = roomFinder(context, rooms, roomTypeId);
    const beside = (night: string) => (night < first.night ? first.roomId : last.roomId);
    holdNights({ db, today, refuse }, {
      bookingId, roomTypeId,
      nights: quote.nights.filter(({ night }) => !isHeld(night))
        .map(({ night, rateKobo }) => ({ night, rateKobo, roomId: rooms.length > 0 ? roomOn(night) : beside(night) })),
    });
    db.prepare("UPDATE bookings SET rate_plan_id = ? WHERE id = ?").run(ratePlanId, bookingId);
  });
  const { totalKobo } = moneyOf(db, after);
  mustCost(context, totalKobo, input.totalKobo);
  return { version: after.version, totalKobo };
});

const assignRoom = handle(contract.assignRoom, (input, context) => {
  const { db, now, refuse } = context;
  const booking = getCurrentBooking(context, input);
  const roomOn = roomFinder(context, input.rooms, booking.roomTypeId);
  const { version } = change(context, booking, () => giveRoom({ db, today: workingDay(db, now), refuse }, booking.id, roomOn));
  return { version };
});

const swapRooms = handle(contract.swapRooms, ({ bookings }, context) => {
  const { db, now, refuse } = context;
  const [one, other] = bookings.map((each) => getCurrentBooking(context, each)) as [Booking, Booking];
  if (one.roomTypeId !== other.roomTypeId) throw refuse("WRONG_ROOM_TYPE", "These guests booked different types of room.");
  const first = change(context, one, () => swapNights({ db, today: workingDay(db, now), refuse }, one.id, other.id));
  const second = change(context, other, () => {});
  return { versions: [first.version, second.version] as [number, number] };
});

export const bookingHandlers = [createBooking, changeBooking, changeDates, assignRoom, swapRooms];
