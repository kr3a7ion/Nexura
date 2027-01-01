import { addKobo, type Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
import { vatOn } from "../../kernel/tax.ts";
import { billMoney, foliosOf } from "../finance/public.ts";
import { readHotel } from "../settings/public.ts";
import type { Booking } from "./bookings.ts";

/** What the hotel's terms still ask for before keys are given, for the nights that the guest pays. */
export function depositDue(db: Db, { id, nights }: Booking): Kobo {
  const first = nights.slice(0, readHotel(db).bookingPolicy.depositNights).filter(({ billFolioId }) => billFolioId === null);
  const deposit = addKobo(...first.flatMap(({ night, rateKobo }) => [rateKobo, vatOn(db, rateKobo, night)]));
  return Math.max(0, deposit - billMoney(db, { folioId: foliosOf(db, id)[0].id }).paidKobo);
}
