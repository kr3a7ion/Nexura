// Ending a booking that never became a stay: a cancellation or a no-show.
import { mulRate, type Kobo } from "@hms/contract/money";
import { timeOn } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { billOf } from "../finance/public.ts";
import { readHotel } from "../settings/public.ts";
import type { Booking } from "./bookings.ts";

export type EndKind = "cancelled" | "no show";

const HOUR_MS = 60 * 60_000;

/** Whole hours until check-in, and whether that is too late to cancel for free. */
function deadlineOf(db: Db, arrival: string, now: number): { hoursAhead: number; isLate: boolean } {
  const { details, bookingPolicy } = readHotel(db);
  const hoursAhead = Math.floor((timeOn(arrival, details.checkInTime) - now) / HOUR_MS);
  return { hoursAhead, isLate: hoursAhead < bookingPolicy.freeHours };
}

/** The rate the fee is a share of: the first night's, or a higher one it had at a late change of dates. */
const feeRate = ({ nights, lateRateKobo }: Booking) => Math.max(nights[0]!.rateKobo, lateRateKobo ?? 0);

/** What a change of dates must remember. Otherwise a late guest could move far ahead, and then cancel for free. */
export const lateRateAfterMove = (db: Db, booking: Booking, now: number): Kobo | null =>
  (deadlineOf(db, booking.arrival, now).isLate ? feeRate(booking) : booking.lateRateKobo);

/** The fee is a share of one night's rate, and that share includes the tax. The hotel keeps only what was paid. */
export function endingFee(db: Db, booking: Booking, kind: EndKind, now: number): { hoursAhead: number; feeKobo: Kobo; keptKobo: Kobo; owedBackKobo: Kobo } {
  const { cancelPct, noShowPct } = readHotel(db).bookingPolicy;
  const { hoursAhead, isLate } = deadlineOf(db, booking.arrival, now);
  const cancelNow = isLate || booking.lateRateKobo !== null ? cancelPct : 0;
  const feeKobo = mulRate(feeRate(booking), (kind === "no show" ? noShowPct : cancelNow) * 100);
  const { paidKobo } = billOf(db, booking.id);
  const keptKobo = Math.min(feeKobo, paidKobo);
  return { hoursAhead, feeKobo, keptKobo, owedBackKobo: paidKobo - keptKobo };
}
