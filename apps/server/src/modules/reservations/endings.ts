// Ending a booking that never became a stay: a cancellation or a no-show.
import { addKobo, mulRate, type Kobo } from "@hms/contract/money";
import { timeOn } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { foliosOf, postedMoney, unspentElsewhere } from "../finance/public.ts";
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

/**
 * The bill of the group or company that owes the fee. Null: the guest does. It is who was paying for the first night when
 * it became too late to cancel for free. After that `lateRateKobo` is set by the first change, and no change moves the fee.
 */
const feeFolioOf = ({ nights, lateRateKobo, lateFolioId }: Booking): string | null =>
  (lateRateKobo === null ? nights[0]!.billFolioId : lateFolioId);

/** What a change of dates or of who pays must remember. Otherwise a late guest could move far ahead, and then cancel for free. */
export const lateAfterChange = (db: Db, booking: Booking, now: number): { rateKobo: Kobo | null; folioId: string | null } =>
  (booking.status === "confirmed" && deadlineOf(db, booking.arrival, now).isLate
    ? { rateKobo: feeRate(booking), folioId: feeFolioOf(booking) } : { rateKobo: booking.lateRateKobo, folioId: booking.lateFolioId });

/** What the guest paid above what was charged on their own bill. What a group or a company paid is theirs, and shows on their bill. */
export const owedBack = (db: Db, bookingId: string): Kobo => Math.max(0, -postedMoney(db, { folioId: foliosOf(db, bookingId)[0].id }).dueKobo);

/**
 * The fee is a share of one night's rate, and that share includes the tax. From a guest the hotel keeps only what was
 * paid and is not spent. A group or a company that pays for the room is billed for all of it.
 */
export function endingFee(db: Db, booking: Booking, kind: EndKind, now: number) {
  const { cancelPct, noShowPct } = readHotel(db).bookingPolicy;
  const { hoursAhead, isLate } = deadlineOf(db, booking.arrival, now);
  const cancelNow = isLate || booking.lateRateKobo !== null ? cancelPct : 0;
  const feeKobo = mulRate(feeRate(booking), (kind === "no show" ? noShowPct : cancelNow) * 100);
  const [own] = foliosOf(db, booking.id);
  const otherId = feeFolioOf(booking);
  // The guest's money on other bills comes back when the nights are dropped.
  const elsewhere = unspentElsewhere(db, own, []).map(({ amountKobo }) => amountKobo);
  const spareKobo = Math.max(0, addKobo(...elsewhere) - postedMoney(db, { folioId: own.id }).dueKobo);
  const keptKobo = otherId === null ? Math.min(feeKobo, spareKobo) : 0;
  return { folioId: otherId ?? own.id, hoursAhead, feeKobo, keptKobo, billedKobo: otherId === null ? 0 : feeKobo, owedBackKobo: spareKobo - keptKobo };
}
