// The money a booking or a group brings before anyone arrives: a deposit, and the fee when a booking is cancelled.
// Part 7 builds the rest of the bill on these records.
import crypto from "node:crypto";
import type { PaymentIn } from "@hms/contract/finance/payments";
import { subKobo, type Kobo } from "@hms/contract/money";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { vatWithin } from "../../kernel/tax.ts";
import type { Context } from "../../runner/handler.ts";

type Taking = Pick<Context, "db" | "now" | "person" | "changed">;

type Owner = { bookingId: string } | { groupId: string };

/** Opens the bill with the booking or the group, so a deposit has a place to go. */
export function openFolio({ db, now, changed }: Taking, owner: Owner, number: string): string {
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO folios (id, number, booking_id, group_id, created_at) VALUES (@id, @number, @bookingId, @groupId, @now)")
    .run({ id, number, bookingId: null, groupId: null, ...owner, now });
  const folio = { number, ...owner };
  changed({ topic: "bills", record: "folio", id, version: 1, before: null, after: folio, central: folio });
  return id;
}

/** Money taken counts on the day the books are on, whatever the clock says. */
export function takePayment({ db, now, person, changed }: Taking, folioId: string, payment: PaymentIn): void {
  const { amountKobo, method, reference } = payment;
  const id = crypto.randomUUIDv7();
  const day = businessDate(db);
  db.prepare("INSERT INTO payments (id, amount_kobo, method, reference, business_date, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, amountKobo, method, reference, day, now, person.personId);
  db.prepare("INSERT INTO payment_allocations (payment_id, folio_id, amount_kobo) VALUES (?, ?, ?)").run(id, folioId, amountKobo);
  const saved = { ...payment, businessDate: day, allocations: [{ folioId, amountKobo }] };
  changed({ topic: "bills", record: "payment", id, version: 1, before: null, after: saved, central: saved });
}

/** Puts a fee that includes VAT on the bill, as the fee and its tax. */
export function addFee({ db, now, person, changed }: Taking, folioId: string, kind: "cancellation fee" | "no-show fee", withVatKobo: Kobo): void {
  const day = businessDate(db)!;
  const vatKobo = vatWithin(db, withVatKobo, day);
  const add = db.prepare(`
    INSERT INTO folio_entries (id, folio_id, kind, of_entry_id, amount_kobo, business_date, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  function entry(kindOf: typeof kind | "vat", amountKobo: Kobo, ofEntryId: string | null): string {
    const id = crypto.randomUUIDv7();
    add.run(id, folioId, kindOf, ofEntryId, amountKobo, day, now, person.personId);
    const after = { folioId, kind: kindOf, ofEntryId, amountKobo, businessDate: day };
    changed({ topic: "bills", record: "folioEntry", id, version: 1, before: null, after, central: after });
    return id;
  }
  const feeId = entry(kind, subKobo(withVatKobo, vatKobo), null);
  if (vatKobo > 0) entry("vat", vatKobo, feeId);
}

/** What is on the bills of a booking or a group, and what was paid onto them. */
export function billOf(db: Db, ownerId: string): { postedKobo: Kobo; paidKobo: Kobo } {
  return db.prepare(`
    SELECT (SELECT coalesce(sum(e.amount_kobo), 0) FROM folio_entries e JOIN folios f ON f.id = e.folio_id WHERE f.booking_id = @ownerId OR f.group_id = @ownerId) AS postedKobo,
           (SELECT coalesce(sum(a.amount_kobo), 0) FROM payment_allocations a JOIN folios f ON f.id = a.folio_id WHERE f.booking_id = @ownerId OR f.group_id = @ownerId) AS paidKobo`)
    .get({ ownerId }) as { postedKobo: Kobo; paidKobo: Kobo };
}

export const folioOf = (db: Db, ownerId: string) =>
  db.prepare("SELECT id, number FROM folios WHERE booking_id = @ownerId OR group_id = @ownerId").get({ ownerId }) as { id: string; number: string };

export const paymentsOf = (db: Db, ownerId: string) => db.prepare(`
  SELECT p.id, a.amount_kobo AS amountKobo, p.method, p.reference, s.name AS "by", p.created_at AS at
  FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN folios f ON f.id = a.folio_id JOIN staff s ON s.id = p.created_by
  WHERE f.booking_id = @ownerId OR f.group_id = @ownerId ORDER BY p.created_at, p.id`)
  .all({ ownerId }) as { id: string; amountKobo: Kobo; method: PaymentIn["method"]; reference: string; by: string; at: number }[];
