import { addKobo, mulKobo } from "@hms/contract/money";
import * as contract from "@hms/contract/signature/signing";
import { workingDay } from "../../../kernel/businessDate.ts";
import { vatOn } from "../../../kernel/tax.ts";
import { addNights } from "../../../kernel/nights.ts";
import { handle } from "../../../runner/handler.ts";
import { billMoney, foliosOf, paymentsOn } from "../../finance/public.ts";
import { quoteStay } from "../../property/public.ts";
import { findExtras, mustCost } from "../../reservations/public.ts";
import { readHotel } from "../../settings/public.ts";
import { openRequest, signatureOf } from "../../signature/public.ts";
import { cardOf } from "../card.ts";
import { leavesBy } from "../lettingIn.ts";
import { nightsInType, totalWith } from "../prices.ts";
import { getBooking, timeToLeave } from "../stays.ts";

export const askToSign = handle(contract.askToSign, (input, context) => {
  const { db, now, refuse } = context;
  const { on, stay, roomId, totalKobo } = input;
  const today = workingDay(db, now);
  const roomTypeId = db.prepare("SELECT room_type_id FROM rooms WHERE id = ? AND removed_at IS NULL").pluck().get(roomId) as string | undefined;
  if (roomTypeId === undefined) throw refuse("NO_SUCH_ROOM", "There is no such room.", { field: "roomId" });

  if ("bookingId" in stay) {
    const booking = getBooking(context, stay.bookingId);
    if (booking.status !== "confirmed") throw refuse("NOT_ARRIVING", "This guest is checked in already, or the booking has ended.");
    const left = nightsInType(db, booking, roomTypeId, today);
    mustCost(context, totalWith(db, booking, left), totalKobo);
    const nights = [...booking.nights.filter(({ night }) => night < today), ...left];
    return openRequest(context, cardOf(db, { ...booking, ...input, leavesBy: leavesBy(db, booking.extras), nights }), on);
  }

  const { nights, problem } = quoteStay(db, { ...stay, roomTypeId, from: today });
  if (problem) throw refuse("NOT_FOR_SALE", problem);
  const extras = findExtras(context, readHotel(db).extras, stay.extras);
  const costs = extras.map(({ priceKobo, per }) => mulKobo(priceKobo, per === "night" ? stay.nights : 1)).map((kobo) => addKobo(kobo, vatOn(db, kobo, today)));
  mustCost(context, addKobo(...costs, ...nights.flatMap(({ rateKobo, vatKobo }) => [rateKobo, vatKobo])), totalKobo);
  return openRequest(context, cardOf(db, { ...input, arrival: today, departure: addNights(today, stay.nights), leavesBy: leavesBy(db, extras), nights }), on);
});

export const showCard = handle(contract.showCard, ({ bookingId }, context) => {
  const { db, refuse } = context;
  const booking = getBooking(context, bookingId);
  const signature = signatureOf(db, bookingId);
  if (!signature) throw refuse("NO_SIGNATURE", "There is no signed card for this stay.");
  const { card, signedAt, ...shown } = signature;
  const signed = contract.SignCard.parse(JSON.parse(card.reveal()));
  const room = db.prepare("SELECT number FROM rooms WHERE id = ?").pluck().get(booking.roomId) as string;
  const now = { room, to: booking.departure, leavesBy: timeToLeave(db, booking), totalKobo: billMoney(db, { bookingId }).totalKobo };
  const isSame = now.room === signed.room && now.to === signed.to && now.leavesBy === signed.leavesBy && now.totalKobo === signed.totalKobo;
  return {
    ...shown, signedAt, card,
    changed: isSame ? null : now,
    payments: paymentsOn(db, foliosOf(db, bookingId)[0].id).map(({ amountKobo, method, at }) => ({ amountKobo, method, at, isAfterSigning: at > signedAt })),
  };
});
