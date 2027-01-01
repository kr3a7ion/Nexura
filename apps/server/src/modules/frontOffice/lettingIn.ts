// What happens when a guest gets the room, whether they booked or walked in.
import { formatNaira, type Kobo } from "@hms/contract/money";
import type { PaymentIn } from "@hms/contract/finance/payments";
import type { walkIn } from "@hms/contract/frontOffice/stays";
import type { IdCard } from "@hms/contract/guests/guests";
import type { KeyChoice } from "@hms/contract/security/keys";
import { calendarDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { billMoney, foliosOf, postExtras, takePayment } from "../finance/public.ts";
import { recordIdCard } from "../guests/public.ts";
import { changeBooking, type Booking } from "../reservations/public.ts";
import { issueKeys } from "../security/public.ts";
import { readHotel } from "../settings/public.ts";
import { keysEnd } from "./stays.ts";

type LettingIn = Context<Pick<typeof walkIn.refusals, "ID_EXPIRED" | "TOO_MUCH">>;

/** A guest who ordered a late check-out may stay until then. */
const LATE_CHECK_OUT = "14:00";

/** From the extras, when one is a late check-out. */
export function leavesBy(db: Db, extras: readonly { name: string; charge?: string }[]): string | null {
  const isOrdered = extras.some(({ name, charge }) => charge !== "dropped" && /^late check-?out/i.test(name));
  return isOrdered && readHotel(db).details.checkOutTime < LATE_CHECK_OUT ? LATE_CHECK_OUT : null;
}

/** The guest is now in the house. Their nights must be in this room already. The extras go on the bill. */
export function letIn(context: LettingIn, before: Booking, { roomId, idCard, keys }: { roomId: string; idCard: IdCard; keys: KeyChoice }, write = () => {}): Booking {
  const { db, now, refuse } = context;
  if (idCard.expiresOn !== null && idCard.expiresOn < calendarDay(now)) {
    throw refuse("ID_EXPIRED", "This ID has expired. Ask the guest for another one.", { field: "idCard.expiresOn" });
  }
  const booking = changeBooking(context, before, () => {
    write();
    db.prepare("UPDATE bookings SET status = 'in house', room_id = ?, checked_in_at = ?, leaves_by = ? WHERE id = ?").run(roomId, now, leavesBy(db, before.extras), before.id);
    postExtras(context, before.id);
  });
  recordIdCard(context, booking.id, idCard);
  issueKeys(context, booking.id, roomId, keysEnd(db, booking), keys);
  return booking;
}

/** Money at the desk, with one receipt. */
export function payAtDesk(context: LettingIn, bookingId: string, payments: readonly PaymentIn[]): { receiptId: string | null; receiptNumber: string | null } {
  if (payments.length === 0) return { receiptId: null, receiptNumber: null };
  const { db, refuse } = context;
  const [own] = foliosOf(db, bookingId);
  const dueKobo: Kobo = billMoney(db, { folioId: own.id }).dueKobo;
  if (payments.reduce((sum, { amountKobo }) => sum + amountKobo, 0) > dueKobo) {
    throw refuse("TOO_MUCH", `Take up to ${formatNaira(Math.max(0, dueKobo))}, all that is left on the guest's own bill.`, { field: "payments" });
  }
  const { id, number } = takePayment(context, own, payments);
  return { receiptId: id, receiptNumber: number };
}
