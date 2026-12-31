import type { TaxKind } from "@hms/contract/property/tax";
import { mulRate, type Kobo } from "@hms/contract/money";
import type { Db } from "./db.ts";

/** The rate in force on a day, in hundredths of a percent. 0 when the tax is off. */
export const taxRateOn = (db: Db, kind: TaxKind, day: string): number =>
  (db.prepare("SELECT rate_bp FROM tax_codes WHERE kind = ? AND from_day <= ? ORDER BY from_day DESC LIMIT 1")
    .pluck().get(kind, day) as number | undefined) ?? 0;

/** The VAT on one night or one charge, rounded to the kobo by itself (section 4.3). */
export const vatOn = (db: Db, amount: Kobo, day: string): Kobo => mulRate(amount, taxRateOn(db, "vat", day));

/** The same for many lines. It looks up the rate of each day once. */
export function vatOnMany(db: Db): (amount: Kobo, day: string) => Kobo {
  const rates = new Map<string, number>();
  return (amount, day) => {
    const rate = rates.get(day) ?? taxRateOn(db, "vat", day);
    rates.set(day, rate);
    return mulRate(amount, rate);
  };
}

/** The part of an amount that is VAT, when the amount includes it. */
export function vatWithin(db: Db, amount: Kobo, day: string): Kobo {
  const rate = taxRateOn(db, "vat", day);
  return Math.round((amount * rate) / (10_000 + rate));
}
