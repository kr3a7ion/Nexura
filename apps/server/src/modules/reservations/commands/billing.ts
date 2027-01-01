// Who pays for a stay. Here and not with the bills, because it changes the booking.
import * as contract from "@hms/contract/finance/bills";
import { nthOf } from "../../../kernel/numbers.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { findAccount, foliosOf, getFolio, moveLines, mustBeOpen, openFolio, type Folio } from "../../finance/public.ts";
import { changeBooking, findBooking, type Booking } from "../bookings.ts";
import { lateAfterChange } from "../endings.ts";

type Moving = Context<Omit<typeof contract.moveCharges.refusals, "NO_SUCH_BILL">>;

function move(context: Moving, booking: Booking, from: Folio, to: Folio, { lineIds, totalKobo }: { lineIds: string[]; totalKobo: number }) {
  const { db, now } = context;
  let moved = { totalKobo: 0, paidKobo: 0 };
  changeBooking(context, booking, () => {
    // Otherwise the fee of a guest who is about to cancel could be moved to a bill that has no money on it.
    const { rateKobo, folioId } = lateAfterChange(db, booking, now);
    db.prepare("UPDATE bookings SET late_rate_kobo = ?, late_folio_id = ? WHERE id = ?").run(rateKobo, folioId, booking.id);
    moved = moveLines(context, booking.id, from, to, lineIds, totalKobo);
  });
  return moved;
}

const moveCharges = handle(contract.moveCharges, (input, context) => {
  const { db, refuse } = context;
  const from = getFolio(context, input.folioId);
  const to = getFolio(context, input.toFolioId);
  const bookingId = from.bookingId ?? to.bookingId;
  const booking = bookingId === null ? undefined : findBooking(db, bookingId);
  const paysFor = (folio: Folio) => folio.bookingId === bookingId || (folio.groupId !== null && folio.groupId === booking?.groupId);
  if (!booking || !paysFor(from) || !paysFor(to)) throw refuse("NOT_THEIR_BILL", `Bill ${to.number} does not pay for this guest.`);
  mustBeOpen(context, from.bookingId === null ? to : from);
  return move(context, booking, from, to, input);
});

const billCompany = handle(contract.billCompany, (input, context) => {
  const { db, refuse } = context;
  const { bookingId, accountId, reference } = input;
  const booking = findBooking(db, bookingId);
  if (!booking) throw refuse("NO_SUCH_BOOKING", "There is no such booking.");
  if (!findAccount(db, accountId)) throw refuse("NO_SUCH_ACCOUNT", "There is no such account.");
  const folios = foliosOf(db, bookingId);
  const [own] = folios;
  mustBeOpen(context, own);
  const theirs = folios.find((folio) => folio.accountId === accountId && folio.reference === reference)
    ?? openFolio(context, { bookingId, accountId, reference, number: nthOf(context.db, own.number, folios.length + 1) });
  const moved = move(context, booking, own, theirs, input);
  if (moved.paidKobo === moved.totalKobo) throw refuse("NOTHING_TO_MOVE", "The guest has paid for all of this already. There is nothing left for the company to pay.");
  return { folioId: theirs.id, number: theirs.number, ...moved };
});

export const billingHandlers = [moveCharges, billCompany];
