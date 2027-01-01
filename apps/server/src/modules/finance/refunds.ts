// Money that goes back to whoever paid it.
import crypto from "node:crypto";
import type { PAYMENT_METHODS } from "@hms/contract/finance/payments";
import { addKobo, type Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import { billMoney } from "./bill.ts";
import type { Writing } from "./folios.ts";
import { allocate, paymentsOn } from "./payments.ts";

export type Method = (typeof PAYMENT_METHODS)[number];

export interface Refund {
  id: string;
  number: string;
  folioId: string;
  amountKobo: Kobo;
  method: Method;
  at: number;
  paidAt: number | null;
  paidBy: string | null;
  reference: string;
}

const REFUND = `
  SELECT r.id, r.number, r.folio_id AS folioId, r.amount_kobo AS amountKobo, r.method, r.created_at AS at, r.paid_at AS paidAt, s.name AS paidBy, r.paid_reference AS reference
  FROM refunds r LEFT JOIN staff s ON s.id = r.paid_by`;

export const findRefund = (db: Db, id: string) => db.prepare(`${REFUND} WHERE r.id = ?`).get(id) as Refund | undefined;
export const refundsOn = (db: Db, folioId: string) => db.prepare(`${REFUND} WHERE r.folio_id = ? ORDER BY r.rowid`).all(folioId) as Refund[];
export const unpaidRefunds = (db: Db) => db.prepare(`${REFUND} WHERE r.paid_at IS NULL ORDER BY r.created_at, r.rowid`).all() as Refund[];

/**
 * Without what a guest had paid on another bill, before a charge moved here with its money, and without tax that was
 * withheld, which the hotel never had.
 */
const ownPaymentsOn = (db: Db, folioId: string) =>
  paymentsOn(db, folioId).flatMap(({ id, method, amountKobo, cameFrom }) => (cameFrom === null && method !== "tax withheld" ? [{ id, method, amountKobo }] : []));

/** What its payer has paid above the bill. A guest's money on a group's or a company's bill is not the payer's to get back. */
export function overpaidOn(db: Db, folioId: string): Kobo {
  const ownKobo = addKobo(...ownPaymentsOn(db, folioId).map(({ amountKobo }) => amountKobo));
  return Math.min(ownKobo, Math.max(0, -billMoney(db, { folioId }).dueKobo));
}

/**
 * Takes the money off the bill at once, so it can't be spent or given back twice, and writes down how much goes back which
 * way: the way it was paid, the latest payment first. Money that came from another bill is not the payer's, and stays.
 */
export function openRefund(context: Writing, folioId: string, amountKobo: Kobo, approvalId: string): void {
  const { db, now, changed } = context;
  let left = amountKobo;
  const parts = ownPaymentsOn(db, folioId).reverse().map((payment) => {
    const partKobo = Math.min(left, payment.amountKobo);
    left -= partKobo;
    return { paymentId: payment.id, method: payment.method, partKobo };
  }).filter(({ partKobo }) => partKobo > 0);
  if (left > 0) throw new Error(`Bill ${folioId} has less money of its own on it than is given back.`);

  for (const [method, ofMethod] of Map.groupBy(parts, (part) => part.method)) {
    const id = crypto.randomUUIDv7();
    const after = {
      number: `RF-${nextNumber(db, "refund").text}`, approvalId, folioId, method,
      amountKobo: ofMethod.reduce((sum, { partKobo }) => sum + partKobo, 0),
    };
    db.prepare(`
      INSERT INTO refunds (id, number, approval_id, folio_id, amount_kobo, method, created_at)
      VALUES (@id, @number, @approvalId, @folioId, @amountKobo, @method, @now)`).run({ ...after, id, now });
    changed({ topic: "bills", record: "refund", id, version: 1, before: null, after, central: after });
    for (const { paymentId, partKobo } of ofMethod) allocate(context, paymentId, folioId, -partKobo, { refundId: id });
  }
}
