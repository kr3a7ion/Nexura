// Corrections that depend on the booking: an agreed rate, and money back.
import * as refunds from "@hms/contract/finance/corrections";
import { formatNaira, type Kobo } from "@hms/contract/money";
import * as contract from "@hms/contract/reservations/bookings";
import { approvable, type Doing } from "../../approvals/public.ts";
import { billMoney, foliosOf, getFolio, mustBeWithinCredit, openRefund, overpaidOn, paymentsOn, quoteRate, returnUnspent, setRate, type Folio } from "../../finance/public.ts";
import { changeBooking, findBooking, type Booking } from "../bookings.ts";
import { endingFee, lateAfterChange } from "../endings.ts";
import { mustCost } from "../newBooking.ts";

function getStay({ db, refuse }: Doing<typeof contract.changeRate.refusals>, bookingId: string): Booking {
  const booking = findBooking(db, bookingId);
  if (!booking) throw refuse("NO_SUCH_BOOKING", "There is no such booking.");
  if (booking.status !== "confirmed" && booking.status !== "in house") throw refuse("NOT_OPEN", "That booking has ended.");
  return booking;
}

export const changeRate = approvable(contract.changeRate, {
  kind: "rate",
  look({ bookingId, rateKobo, totalKobo }, context) {
    const { nights } = getStay(context, bookingId);
    const rates = [...new Set(nights.map((night) => formatNaira(night.rateKobo)))].join(", ");
    return {
      mustAsk: true, folioId: foliosOf(context.db, bookingId)[0].id, subject: bookingId, amountKobo: totalKobo,
      detail: `${formatNaira(rateKobo)} a night before VAT instead of ${rates}, for ${nights.length} ${nights.length === 1 ? "night" : "nights"}`,
    };
  },
  carryOut({ bookingId, rateKobo, totalKobo: told }, context) {
    const { db, now, refuse } = context;
    const booking = getStay(context, bookingId);
    if (booking.nights.every((night) => night.rateKobo === rateKobo)) throw refuse("SAME_RATE", "Every night has this rate already.", { field: "rateKobo" });
    const [own, ...others] = foliosOf(db, bookingId);
    const companies = others.map((folio) => ({ folio, owed: billMoney(db, { folioId: folio.id }).dueKobo }));
    changeBooking(context, booking, () => {
      // Otherwise the fee of a guest who is about to cancel could be made smaller first.
      const late = lateAfterChange(db, booking, now);
      db.prepare("UPDATE bookings SET late_rate_kobo = ?, late_folio_id = ? WHERE id = ?").run(late.rateKobo, late.folioId, bookingId);
      setRate(context, bookingId, rateKobo);
    });
    mustCost(context, quoteRate(db, bookingId, rateKobo).totalKobo, told);
    returnUnspent(context, own);
    for (const { folio, owed } of companies) mustBeWithinCredit(context, folio.accountId!, billMoney(db, { folioId: folio.id }).dueKobo - owed);
  },
});

/** The most that can go back now: what was paid above the bill, and for a guest who has not come, what a late fee leaves. */
function mostToRefund(context: Doing, folio: Folio): Kobo {
  const { db, now } = context;
  const overpaidKobo = overpaidOn(db, folio.id);
  const booking = folio.bookingId !== null && folio.accountId === null ? findBooking(db, folio.bookingId)! : null;
  if (booking?.status !== "confirmed") return overpaidKobo;
  return Math.min(overpaidKobo, ...(["cancelled", "no show"] as const).map((kind) => endingFee(db, booking, kind, now).owedBackKobo));
}

export const askRefund = approvable(refunds.askRefund, {
  kind: "refund",
  look({ folioId, amountKobo }, context) {
    const { person, refuse } = context;
    const { accountId } = getFolio(context, folioId);
    if (accountId !== null && person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance gives money back to a company.");
    return { mustAsk: true, folioId, subject: folioId, amountKobo, detail: `${formatNaira(amountKobo)} back` };
  },
  carryOut({ folioId, amountKobo }, context, approvalId) {
    const folio = getFolio(context, folioId);
    const mostKobo = mostToRefund(context, folio);
    if (amountKobo > mostKobo) {
      const isShared = paymentsOn(context.db, folioId).some(({ cameFrom }) => cameFrom !== null);
      const most = mostKobo === 0 ? `There is nothing to give back on bill ${folio.number}.` : `At most ${formatNaira(mostKobo)} can go back.`;
      throw context.refuse("TOO_MUCH", isShared ? `${most} A guest paid the rest on their own bill, and gets it back from there.` : most, { field: "amountKobo", details: { mostKobo } });
    }
    openRefund(context, folioId, amountKobo, approvalId!);
  },
});
