import { formatNaira } from "@hms/contract/money";
import * as contract from "@hms/contract/reservations/bookings";
import { workingDay } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { dropNights } from "../../../kernel/roomNights.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { addFee, foliosOf, payerNameOf, returnUnspent } from "../../finance/public.ts";
import { changeBooking, getOpenBooking } from "../bookings.ts";
import { endingFee, type EndKind } from "../endings.ts";

type Input = { bookingId: string; reason: string; keptKobo: number; billedKobo: number };

function end(context: Context<typeof contract.cancelBooking.refusals>, input: Input, kind: EndKind) {
  const { db, now, person, refuse } = context;
  const { bookingId, reason } = input;
  const booking = getOpenBooking(context, bookingId);
  const { folioId, feeKobo, keptKobo, billedKobo, owedBackKobo } = endingFee(db, booking, kind, now);
  if (keptKobo !== input.keptKobo || billedKobo !== input.billedKobo) {
    const message = billedKobo > 0
      ? `${formatNaira(billedKobo)} goes on the bill of ${payerNameOf(db, folioId)}. Tell them first.`
      : `The hotel now keeps ${formatNaira(keptKobo)}. Tell the guest first.`;
    throw refuse("FEE_CHANGED", message, { details: { keptKobo, billedKobo, owedBackKobo } });
  }
  changeBooking(context, booking, () => {
    db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(kind, bookingId);
    dropNights(db, bookingId, booking.arrival);
    db.prepare("UPDATE booking_extras SET charge = 'dropped' WHERE booking_id = ? AND charge = 'planned'").run(bookingId);
    returnUnspent(context, foliosOf(db, bookingId)[0]);
    db.prepare("INSERT INTO booking_endings (booking_id, reason, fee_kobo, kept_kobo, billed_kobo, ended_at, ended_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(bookingId, reason, feeKobo, keptKobo, billedKobo, now, person.personId);
  });
  const chargedKobo = keptKobo + billedKobo;
  if (chargedKobo > 0) addFee(context, folioId, bookingId, kind === "cancelled" ? "cancellation fee" : "no-show fee", chargedKobo);
  return { keptKobo, billedKobo, owedBackKobo };
}

const cancelBooking = handle(contract.cancelBooking, (input, context) => end(context, input, "cancelled"));

const markNoShow = handle(contract.markNoShow, (input, context) => {
  const { arrival } = getOpenBooking(context, input.bookingId);
  if (arrival > workingDay(context.db, context.now)) throw context.refuse("NOT_DUE", `This guest is not due before ${sayNight(arrival)}.`);
  return end(context, input, "no show");
});

export const endingHandlers = [cancelBooking, markNoShow];
