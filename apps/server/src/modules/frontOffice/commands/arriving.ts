import * as contract from "@hms/contract/frontOffice/stays";
import { formatNaira } from "@hms/contract/money";
import { workingDay } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { giveRoom } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { billMoney } from "../../finance/public.ts";
import { recordGuest } from "../../guests/public.ts";
import { quoteStay } from "../../property/public.ts";
import { addBookingNote, depositDue, findBooking, mustCost, mustFitIn, placeBooking } from "../../reservations/public.ts";
import { useSignature } from "../../signature/public.ts";
import { cardOf } from "../card.ts";
import { letIn, payAtDesk } from "../lettingIn.ts";
import { nightsInType, saveRates } from "../prices.ts";
import { getBooking, mustBeCurrent, mustBeReady } from "../stays.ts";

const checkIn = handle(contract.checkIn, (input, context) => {
  const { db, now, refuse } = context;
  const { bookingId, roomId, guest, adults, children, lowerRoomReason } = input;
  const booking = getBooking(context, bookingId);
  if (booking.status !== "confirmed") {
    throw refuse("NOT_ARRIVING", booking.status === "in house" ? "This guest is checked in already." : "This booking has ended.");
  }
  mustBeCurrent(context, booking, input.version);
  const today = workingDay(db, now);
  if (booking.arrival > today) throw refuse("NOT_DUE", `This guest is not due before ${sayNight(booking.arrival)}. Change the dates first.`);
  mustBeReady(context, roomId);

  const planned = booking.nights.filter(({ night }) => night >= today);
  // Someone who agreed to move during the stay keeps that plan, unless they start in another room.
  const roomOn = planned[0]?.roomId === roomId ? (night: string) => planned.find((each) => each.night === night)!.roomId! : roomId;
  giveRoom({ db, today, refuse }, bookingId, roomOn);
  const roomTypeId = db.prepare("SELECT room_type_id FROM rooms WHERE id = ?").pluck().get(roomId) as string;
  mustFitIn(context, roomTypeId, input);
  const nights = nightsInType(db, booking, roomTypeId, today);
  const isLower = nights.some(({ rateKobo }, i) => rateKobo < planned[i]!.rateKobo);

  recordGuest(context, booking.guestId, guest, false);
  const after = letIn(context, booking, input, () => {
    saveRates(context, booking, nights);
    db.prepare("UPDATE bookings SET adults = ?, children = ? WHERE id = ?").run(adults, children, bookingId);
  });
  if (isLower) {
    if (lowerRoomReason === "") throw refuse("REASON_NEEDED", "Say why the guest gets a lower room.", { field: "lowerRoomReason" });
    addBookingNote(context, bookingId, `Given a lower room than was booked. ${lowerRoomReason}`);
  }
  mustCost(context, billMoney(db, { bookingId }).totalKobo, input.totalKobo);
  const receipt = payAtDesk(context, bookingId, input.payments);
  const dueKobo = depositDue(db, after);
  if (dueKobo > 0) {
    throw refuse("DEPOSIT_DUE", `The guest still pays ${formatNaira(dueKobo)} before getting keys.`, { field: "payments", details: { dueKobo } });
  }
  useSignature(context, bookingId, input.signature, cardOf(db, { ...after, ...input }));
  return { version: after.version, ...receipt };
});

const walkIn = handle(contract.walkIn, (input, context) => {
  const { db, now } = context;
  const { roomId, ratePlanId, roomTypeId, nights } = input;
  const arrival = workingDay(db, now);
  mustBeReady(context, roomId);
  const quote = quoteStay(db, { ratePlanId, roomTypeId, from: arrival, nights });
  const booked = placeBooking(context, { ...input, arrival, rooms: [{ roomId, from: arrival }], source: "Walk-in", eta: "", deposit: null }, quote, null);
  const stay = letIn(context, findBooking(db, booked.bookingId)!, input);
  useSignature(context, stay.id, input.signature, cardOf(db, { ...input, arrival, departure: stay.departure, leavesBy: stay.leavesBy, nights: stay.nights }));
  return { ...booked, version: stay.version, ...payAtDesk(context, stay.id, input.payments) };
});

export const arrivingHandlers = [checkIn, walkIn];
