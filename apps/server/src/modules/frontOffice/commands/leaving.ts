import * as contract from "@hms/contract/frontOffice/stays";
import { formatNaira } from "@hms/contract/money";
import { checkOutDay, workingDay } from "../../../kernel/businessDate.ts";
import { nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { dropNights, endStay } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { addEarlyFee, billMoney, foliosOf, postNights, returnUnspent } from "../../finance/public.ts";
import { closeRequestsOf } from "../../guestRequests/public.ts";
import { guestLeft } from "../../housekeeping/public.ts";
import { addBookingNote, changeBooking, mustCost } from "../../reservations/public.ts";
import { endKeys } from "../../security/public.ts";
import { earlyLeaving } from "../prices.ts";
import { getCurrentStay, getStay } from "../stays.ts";

const leaveEarly = handle(contract.leaveEarly, (input, context) => {
  const { db, now, refuse } = context;
  const booking = getCurrentStay(context, input);
  const { id } = booking;
  const leaving = earlyLeaving(db, booking, now);
  if (!leaving) throw refuse("NOT_EARLY", "There are no unused nights to take off.");
  mustCost(context, leaving.totalKobo, input.totalKobo);
  const { version } = changeBooking(context, booking, () => {
    dropNights(db, id, leaving.departure);
    db.prepare("UPDATE bookings SET departure = ? WHERE id = ?").run(leaving.departure, id);
  });
  const { folioId, ...fee } = leaving.fee;
  if (leaving.feeKobo > 0) addEarlyFee(context, folioId, id, fee);
  returnUnspent(context, foliosOf(db, id)[0]);
  addBookingNote(context, id, `Leaves early. ${input.reason}`);
  return { version };
});

const checkOut = handle(contract.checkOut, ({ bookingId, overdueReason }, context) => {
  const { db, now, refuse } = context;
  const booking = getStay(context, bookingId);
  if (earlyLeaving(db, booking, now)) {
    throw refuse("EARLY", `This guest stays until ${sayNight(booking.departure)}. Take the unused nights off first.`);
  }
  const leavingOn = checkOutDay(db, now);
  const isOverdue = booking.departure < leavingOn;
  if (isOverdue && overdueReason === "") {
    const nights = nightsBetween(booking.departure, leavingOn).length;
    const said = nights === 1 ? "1 night" : `${nights} nights`;
    throw refuse("OVERDUE", `This guest was due to leave on ${sayNight(booking.departure)}, and ${said} since then ${nights === 1 ? "is" : "are"} not on the bill. Extend the stay, or say why the guest does not pay.`, {
      field: "overdueReason", details: { nights },
    });
  }
  const [own] = foliosOf(db, bookingId);
  changeBooking(context, booking, () => {
    const { posted } = endStay({ db, today: workingDay(db, now) }, bookingId, leavingOn);
    postNights(context, bookingId, posted);
    db.prepare("UPDATE bookings SET status = 'departed', checked_out_at = ?, overdue_reason = ? WHERE id = ?").run(now, isOverdue ? overdueReason : null, bookingId);
  });
  returnUnspent(context, own);
  const { dueKobo } = billMoney(db, { folioId: own.id });
  if (dueKobo > 0) {
    throw refuse("OWED", `${formatNaira(dueKobo)} is still to pay. Take the payment, or let a company pay.`, { details: { folioId: own.id, dueKobo } });
  }
  endKeys(context, bookingId);
  const openLaundry = closeRequestsOf(context, bookingId);
  guestLeft(context, bookingId, booking.roomId!);
  return { owedBackKobo: Math.max(0, -dueKobo), openLaundry };
});

export const leavingHandlers = [leaveEarly, checkOut];
