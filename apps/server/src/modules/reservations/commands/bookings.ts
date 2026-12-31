import * as contract from "@hms/contract/reservations/bookings";
import { workingDay } from "../../../kernel/businessDate.ts";
import { addNights, nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { dropNights, giveRoom, holdNights, swapRooms as swapNights } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { billMoney, foliosOf, groupFolioOf, mustBeWithinCredit, returnUnspent } from "../../finance/public.ts";
import { quoteStay, shortStayProblem } from "../../property/public.ts";
import { changeBooking as change, getCurrentBooking, type Booking } from "../bookings.ts";
import { lateAfterChange } from "../endings.ts";
import { paidByGroup, quoteInGroup } from "../groups.ts";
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

  const [own, ...others] = foliosOf(db, bookingId);
  const companies = others.map((folio) => ({ folio, owed: billMoney(db, { folioId: folio.id }).dueKobo }));

  const after = change(context, booking, () => {
    dropNights(db, bookingId, booking.arrival, arrival);
    dropNights(db, bookingId, departure);
    const late = lateAfterChange(db, booking, now);
    db.prepare("UPDATE bookings SET arrival = ?, departure = ?, late_rate_kobo = ?, late_folio_id = ? WHERE id = ?")
      .run(arrival, departure, late.rateKobo, late.folioId, bookingId);
    if (added.length === 0) return;

    const stay = { ratePlanId, roomTypeId, from: arrival, nights: input.nights };
    const heldNights = held.map(({ night }) => night);
    const quote = groupId === null ? quoteStay(db, stay, heldNights) : quoteInGroup(db, groupId, stay, heldNights);
    if (quote.problem) throw refuse("NOT_FOR_SALE", quote.problem);
    const [first, last] = [held[0]!, held.at(-1)!];
    if (rooms.length > 0 && first.roomId === null && added.length < input.nights) {
      throw refuse("NOT_ONE_ROOM", "Give the booking a room for the nights it has first.");
    }
    // A group pays for the nights it still holds. Any other added night is the guest's own, until someone moves it.
    const paidNights = groupId === null ? [] : paidByGroup(db, groupId, roomTypeId, added);
    const groupFolioId = groupId === null ? null : groupFolioOf(db, groupId).id;
    const roomOn = roomFinder(context, rooms, roomTypeId);
    const beside = (night: string) => (night < first.night ? first.roomId : last.roomId);
    holdNights({ db, today, refuse }, {
      bookingId, roomTypeId,
      nights: quote.nights.filter(({ night }) => !isHeld(night))
        .map(({ night, rateKobo }) => ({
          night, rateKobo, roomId: rooms.length > 0 ? roomOn(night) : beside(night), billFolioId: paidNights.includes(night) ? groupFolioId : null,
        })),
    });
    db.prepare("UPDATE bookings SET rate_plan_id = ? WHERE id = ?").run(ratePlanId, bookingId);
  });
  returnUnspent(context, own);
  const { totalKobo } = billMoney(db, { bookingId });
  mustCost(context, totalKobo, input.totalKobo);
  // A company pays no added night, but it may pay an extra that costs more on a longer stay.
  for (const { folio, owed } of companies) {
    mustBeWithinCredit(context, folio.accountId!, billMoney(db, { folioId: folio.id }).dueKobo - owed);
  }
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
