// Money that came in, the receipt for it, and the bills it is for.
import crypto from "node:crypto";
import type { Receipt } from "@hms/contract/finance/documents";
import type { SETTLED_BY } from "@hms/contract/finance/payments";
import { addKobo, formatNaira, subKobo, type Kobo } from "@hms/contract/money";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { billMoney, extrasOn, nightsOn, type Agreed, type BillMoney } from "./bill.ts";
import { issue, type About } from "./documents.ts";
import { findFolio, payerOf, type Folio, type Writing } from "./folios.ts";

export interface Settling {
  amountKobo: Kobo;
  method: (typeof SETTLED_BY)[number];
  /** From the card machine or the bank, or the number of a tax certificate. */
  reference: string;
  /** Of tax withheld. */
  certificateId?: string;
}

/** Payments, and the parts of bills that they settle together. */
export interface Lot {
  payments: readonly Settling[];
  parts: readonly { folio: Folio; amountKobo: Kobo }[];
}

/** Gives a part of a payment to a bill, or with less than zero takes it away again: to another bill, as a refund, or as tax entered by mistake. */
export function allocate({ db, now, person, changed }: Writing, paymentId: string, folioId: string, amountKobo: Kobo, { refundId = null, takenBackId = null }: { refundId?: string | null; takenBackId?: string | null } = {}): void {
  const id = crypto.randomUUIDv7();
  const day = businessDate(db)!;
  db.prepare("INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, business_date, created_at, created_by, refund_id, taken_back_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, paymentId, folioId, amountKobo, day, now, person.personId, refundId, takenBackId);
  const after = { paymentId, folioId, amountKobo, businessDate: day, refundId, takenBackId };
  changed({ topic: "bills", record: "paymentAllocation", id, version: 1, before: null, after, central: after });
}

function purposeOf(db: Db, folio: About, before: Pick<BillMoney, "paidKobo">, dueKobo: Kobo): Receipt["purpose"] {
  // A group pays ahead, before its guests are named and their rooms are on the bill.
  const isPaid = payerOf(folio) === "group" ? dueKobo === 0 : dueKobo <= 0;
  if (isPaid) return "paid in full";
  const isAhead = folio.bookingId === null || db.prepare("SELECT status FROM bookings WHERE id = ?").pluck().get(folio.bookingId) === "confirmed";
  return isAhead && before.paidKobo === 0 && payerOf(folio) !== "company" ? "deposit" : "part payment";
}

/** Takes money onto a bill, with one receipt. */
export const takePayment = (context: Writing, folio: Folio, payments: readonly Settling[]) =>
  receive(context, folio, [{ payments, parts: [{ folio, amountKobo: addKobo(...payments.map(({ amountKobo }) => amountKobo)) }] }]);

/**
 * One receipt for all lots. `about` is the bill, or the company's account. It counts
 * on the day the books are on, whatever the clock says.
 */
export function receive(context: Writing, about: About, lots: readonly Lot[]): { id: string; number: string } {
  const { db, now, person, changed } = context;
  const payments = lots.flatMap((lot) => lot.payments);
  const ofBill = [...Map.groupBy(lots.flatMap(({ parts }) => parts), ({ folio }) => folio.id).values()]
    .map((its) => ({ folio: its[0]!.folio, amountKobo: addKobo(...its.map(({ amountKobo }) => amountKobo)) }));
  const bills = ofBill.map(({ folio }) => billMoney(db, { folioId: folio.id }));
  const before = (money: "vatKobo" | "totalKobo" | "paidKobo" | "dueKobo") => addKobo(...bills.map((bill) => bill[money]));
  const amountKobo = addKobo(...payments.map((payment) => payment.amountKobo));
  const dueKobo = subKobo(before("dueKobo"), amountKobo);
  const receipt = issue(context, about, amountKobo, {
    kind: "receipt", purpose: purposeOf(db, about, { paidKobo: before("paidKobo") }, dueKobo), amountKobo,
    payments: payments.map(({ method, reference, amountKobo }) => ({ method, reference, amountKobo })),
    ...(about.id === null ? { bills: ofBill.map(({ folio, amountKobo }) => ({ folioNumber: folio.number, reference: folio.reference, amountKobo })) } : {}),
    vatKobo: before("vatKobo"), totalKobo: before("totalKobo"), paidKobo: addKobo(before("paidKobo"), amountKobo), dueKobo,
  });
  const day = businessDate(db)!;
  for (const { payments, parts } of lots) {
    const open = parts.map(({ folio, amountKobo }) => ({ folioId: folio.id, leftKobo: amountKobo }));
    for (const { certificateId = null, ...payment } of payments) {
      const id = crypto.randomUUIDv7();
      const after = { ...payment, businessDate: day, receiptId: receipt.id, certificateId };
      db.prepare(`
        INSERT INTO payments (id, amount_kobo, method, reference, business_date, created_at, created_by, receipt_id, certificate_id)
        VALUES (@id, @amountKobo, @method, @reference, @businessDate, @now, @by, @receiptId, @certificateId)`).run({ ...after, id, now, by: person.personId });
      changed({ topic: "bills", record: "payment", id, version: 1, before: null, after, central: after });
      let leftKobo = payment.amountKobo;
      for (const bill of open) {
        const partKobo = Math.min(leftKobo, bill.leftKobo);
        if (partKobo > 0) allocate(context, id, bill.folioId, partKobo);
        bill.leftKobo = subKobo(bill.leftKobo, partKobo);
        leftKobo = subKobo(leftKobo, partKobo);
      }
    }
  }
  return receipt;
}

/**
 * Moves up to this much of the guest's own money from one bill to another, the latest first. What a group or a company
 * paid was never on `own`, the guest's own bill, and stays where it is.
 */
export function movePayments(context: Writing, own: Folio, from: Folio, to: Folio, upToKobo: Kobo): Kobo {
  const paid = context.db.prepare(`
    SELECT payment_id AS paymentId, sum(amount_kobo) AS amountKobo FROM payment_allocations
    WHERE folio_id = ? AND payment_id IN (SELECT payment_id FROM payment_allocations WHERE folio_id = ?)
    GROUP BY payment_id HAVING sum(amount_kobo) > 0 ORDER BY max(rowid) DESC`)
    .all(from.id, own.id) as { paymentId: string; amountKobo: Kobo }[];
  let left = upToKobo;
  for (const { paymentId, amountKobo } of paid) {
    const part = Math.min(left, amountKobo);
    if (part <= 0) break;
    allocate(context, paymentId, from.id, subKobo(0, part));
    allocate(context, paymentId, to.id, part);
    left = subKobo(left, part);
  }
  return subKobo(upToKobo, left);
}

/** The guest's own money on the bills of a group or a company, above what those bills have for this stay. */
export function unspentElsewhere(db: Db, own: Folio, toCome: readonly Agreed[]): { folioId: string; amountKobo: Kobo }[] {
  const rows = db.prepare(`
    SELECT folio_id AS folioId, sum(amount_kobo) AS paidKobo,
           (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries e WHERE e.folio_id = a.folio_id AND e.booking_id = @bookingId) AS chargedKobo
    FROM payment_allocations a
    WHERE folio_id <> @ownId AND payment_id IN (SELECT payment_id FROM payment_allocations WHERE folio_id = @ownId)
    GROUP BY folio_id HAVING sum(amount_kobo) > 0`)
    .all({ bookingId: own.bookingId, ownId: own.id }) as { folioId: string; paidKobo: Kobo; chargedKobo: Kobo }[];
  return rows.map(({ folioId, paidKobo, chargedKobo }) => {
    const planned = toCome.filter((line) => line.folioId === folioId).flatMap(({ amountKobo, vatKobo }) => [amountKobo, vatKobo]);
    return { folioId, amountKobo: subKobo(paidKobo, addKobo(chargedKobo, ...planned)) };
  }).filter(({ amountKobo }) => amountKobo > 0);
}

/** Gives the guest's bill that money back, after nights were dropped. Otherwise it would be a gift to the group or the company. */
export function returnUnspent(context: Writing, own: Folio): void {
  const { db } = context;
  const of = { bookingId: own.bookingId! };
  for (const { folioId, amountKobo } of unspentElsewhere(db, own, [...nightsOn(db, of), ...extrasOn(db, of)])) {
    movePayments(context, own, findFolio(db, folioId)!, own, amountKobo);
  }
}

/** A company has no balance for money without a bill, so the message says what to do with the rest. */
export const sayTooMuch = ({ number, accountId }: Folio, dueKobo: Kobo): string =>
  `Only ${formatNaira(Math.max(0, dueKobo))} is still owed on bill ${number}.${accountId === null ? "" : " If the company paid more, first book what the rest is for and bill the company, or send the rest back."}`;

/** What was paid onto a bill, and is still there. */
export const paymentsOn = (db: Db, folioId: string) => db.prepare(`
  SELECT p.id, a.amount_kobo AS amountKobo, p.method, p.reference, s.name AS "by", p.created_at AS at, p.receipt_id AS receiptId, d.number AS receiptNumber,
         (SELECT f.number FROM payment_allocations o JOIN folios f ON f.id = o.folio_id
          WHERE o.rowid = (SELECT min(rowid) FROM payment_allocations WHERE payment_id = p.id) AND o.folio_id <> @folioId AND f.account_id IS NULL) AS cameFrom
  FROM (SELECT payment_id, sum(amount_kobo) AS amount_kobo FROM payment_allocations WHERE folio_id = @folioId GROUP BY payment_id HAVING sum(amount_kobo) > 0) a
    JOIN payments p ON p.id = a.payment_id JOIN staff s ON s.id = p.created_by LEFT JOIN documents d ON d.id = p.receipt_id
  ORDER BY p.rowid`).all({ folioId }) as {
    id: string; amountKobo: Kobo; method: Settling["method"]; reference: string; by: string; at: number;
    receiptId: string | null; receiptNumber: string | null; cameFrom: string | null;
  }[];
