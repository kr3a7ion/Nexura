import crypto from "node:crypto";
import type { Db } from "./db.ts";

/** How many digits each number has at least. */
const DIGITS = { booking: 4, guest: 3, group: 3, waitlist: 3, account: 3, receipt: 5, invoice: 5, "credit note": 5, approval: 3, refund: 3, request: 3, "found item": 4 };
/** Without letters and digits that look alike. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** The letters that new numbers have in front. Null until the database first went back to an earlier copy. */
const seriesOf = (db: Db) => (db.prepare("SELECT letters FROM number_series ORDER BY n DESC LIMIT 1").pluck().get() ?? null) as string | null;

/** The next number people see, such as 2801, or K7QX-2801 in a later series. If the command is refused, it is given back. */
export function nextNumber(db: Db, name: keyof typeof DIGITS): { n: number; text: string } {
  const n = db.prepare("UPDATE counters SET last = last + 1 WHERE name = ? RETURNING last").pluck().get(name) as number;
  const digits = String(n).padStart(DIGITS[name], "0");
  const series = seriesOf(db);
  return { n, text: series === null ? digits : `${series}-${digits}` };
}

/** FO-2801-2: one more of something that has a number. After a return to an earlier copy, that one may be on paper too: FO-2801-K7QX-2. */
export function nthOf(db: Db, number: string, n: number): string {
  const series = seriesOf(db);
  return series === null || number.includes(`-${series}-`) ? `${number}-${n}` : `${number}-${series}-${n}`;
}

/**
 * Begins a new series, for every kind of number. Its letters are drawn by lot and not counted up: someone who goes back to
 * the same copy twice gets other ones the second time, though the copy knows nothing of the first.
 */
export function beginSeries(db: Db, at: number): void {
  const letters = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
  db.prepare(`
    INSERT INTO number_series (letters, begun_at, last_receipt, last_invoice, last_credit_note, reason)
    SELECT ?, ?, (SELECT number FROM documents WHERE kind = 'receipt' ORDER BY n DESC LIMIT 1),
      (SELECT number FROM documents WHERE kind = 'invoice' ORDER BY n DESC LIMIT 1),
      (SELECT number FROM documents WHERE kind = 'credit note' ORDER BY n DESC LIMIT 1), ?`)
    .run(letters, at, "The records went back to an earlier copy. Receipts, invoices and credit notes given out after it may be on paper, and their records are lost.");
}
