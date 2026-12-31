import { formatNaira } from "@hms/contract/money";
import * as contract from "@hms/contract/reservations/bookings";
import { workingDay } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { dropNights } from "../../../kernel/roomNights.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { addFee, folioOf } from "../../finance/public.ts";
import { changeBooking, getOpenBooking } from "../bookings.ts";
import { endingFee, type EndKind } from "../endings.ts";

type Input = { bookingId: string; reason: string; keptKobo: number };

function end(context: Context<typeof contract.cancelBooking.refusals>, { bookingId, reason, keptKobo: told }: Input, kind: EndKind) {
  const { db, now, person, refuse } = context;
  const booking = getOpenBooking(context, bookingId);
  const { feeKobo, keptKobo, owedBackKobo } = endingFee(db, booking, kind, now);
  if (keptKobo !== told) {
    throw refuse("FEE_CHANGED", `The hotel now keeps ${formatNaira(keptKobo)}. Tell the guest first.`, { details: { keptKobo, owedBackKobo } });
  }
  changeBooking(context, booking, () => {
    db.prepare("UPDATE bookings SET status = ? WHERE id = ?").run(kind, bookingId);
    dropNights(db, bookingId, booking.arrival);
    db.prepare("INSERT INTO booking_endings (booking_id, reason, fee_kobo, kept_kobo, ended_at, ended_by) VALUES (?, ?, ?, ?, ?, ?)")
      .run(bookingId, reason, feeKobo, keptKobo, now, person.personId);
  });
  if (keptKobo > 0) addFee(context, folioOf(db, bookingId).id, kind === "cancelled" ? "cancellation fee" : "no-show fee", keptKobo);
  return { keptKobo, owedBackKobo };
}

const cancelBooking = handle(contract.cancelBooking, (input, context) => end(context, input, "cancelled"));

const markNoShow = handle(contract.markNoShow, (input, context) => {
  const { arrival } = getOpenBooking(context, input.bookingId);
  if (arrival > workingDay(context.db, context.now)) throw context.refuse("NOT_DUE", `This guest is not due before ${sayNight(arrival)}.`);
  return end(context, input, "no show");
});

export const endingHandlers = [cancelBooking, markNoShow];
