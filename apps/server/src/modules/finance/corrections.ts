// What makes a bill lower: discounts, voids, and other rates for nights that were charged already.
import { addKobo, subKobo, type Kobo } from "@hms/contract/money";
import type { BillLine } from "@hms/contract/finance/bills";
import type { AppError } from "../../kernel/appError.ts";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { vatOn, vatWithin } from "../../kernel/tax.ts";
import { linesOf, nightsOn, postedMoney } from "./bill.ts";
import { addEntry } from "./entries.ts";
import { findFolio, type Folio, type Writing } from "./folios.ts";
import { toInvoice } from "./invoices.ts";

/**
 * What was taken off a stay so far, on all its bills. A discount on a group's bill is for nobody by name, so it counts for
 * every guest whose charges have been on that bill.
 */
export const takenOffStay = (db: Db, bookingId: string): Kobo => db.prepare(`
  SELECT coalesce(sum(r.amount_kobo), 0) FROM reductions r JOIN folio_entries e ON e.id = r.entry_id
  WHERE e.booking_id = @bookingId
    OR (e.booking_id IS NULL AND e.kind = 'discount' AND e.folio_id IN (SELECT folio_id FROM folio_entries WHERE booking_id = @bookingId))`)
  .pluck().get({ bookingId }) as Kobo;

/** What was taken off a group's own charges, such as a hall, and as discounts on its bill. */
export const takenOffGroup = (db: Db, folioId: string): Kobo => db.prepare(`
  SELECT coalesce(sum(r.amount_kobo), 0) FROM reductions r JOIN folio_entries e ON e.id = r.entry_id
  WHERE e.booking_id IS NULL AND e.folio_id = ?`).pluck().get(folioId) as Kobo;

/** The guests whose charges are or were on a bill. */
export const staysOn = (db: Db, folioId: string) =>
  db.prepare("SELECT DISTINCT booking_id FROM folio_entries WHERE folio_id = ? AND booking_id IS NOT NULL").pluck().all(folioId) as string[];

/**
 * What is on an invoice is settled there, so only the rest can become less. This keeps every bill at zero or more. And a
 * write-off is only for what is owed: if the bill gets lower, it must not turn into money for the payer.
 */
export function mustNotBeBelowZero({ db, refuse }: { db: Db; refuse(code: "BELOW_ZERO", message: string): AppError }, { id, number }: Folio): void {
  const { dueKobo } = postedMoney(db, { folioId: id });
  if (dueKobo < 0 && linesOf(db, id).some(({ kind, counts }) => kind === "write-off" && counts)) {
    throw refuse("BELOW_ZERO", `Part of bill ${number} was written off, and less than that would now be owed. Take the write-off back first.`);
  }
  if (toInvoice(db, id).totalKobo >= 0) return;
  throw refuse("BELOW_ZERO", `More would then be off bill ${number} than was charged on it and is on no invoice yet.`);
}

function recordReduction({ db, changed }: Writing, entryId: string, amountKobo: Kobo, reason: string, approvalId: string | null): void {
  db.prepare("INSERT INTO reductions (entry_id, amount_kobo, reason, approval_id) VALUES (?, ?, ?, ?)").run(entryId, amountKobo, reason, approvalId);
  const after = { entryId, amountKobo, approvalId };
  changed({ topic: "bills", record: "reduction", id: entryId, version: 1, before: null, after, central: after });
}

/** The amount has the VAT in it, so the VAT that the hotel owes becomes less too. */
export function addDiscount(context: Writing, folio: Folio, withVatKobo: Kobo, reason: string, approvalId: string | null): void {
  const vatKobo = vatWithin(context.db, withVatKobo, businessDate(context.db)!);
  const id = addEntry(context, folio.id, {
    kind: "discount", category: "", description: `Discount: ${reason}`, bookingId: folio.bookingId, night: null, quantity: 1,
    amountKobo: subKobo(vatKobo, withVatKobo), vatKobo: subKobo(0, vatKobo),
  });
  recordReduction(context, id, withVatKobo, reason, approvalId);
}

/** Gives up a part of what is owed. The tax stays as it was charged. It counts as taken off the stay, so taking it back leaves the desk's limit as it was. */
export function addWriteOff(context: Writing, folio: Folio, amountKobo: Kobo, reason: string, approvalId: string | null): void {
  const id = addEntry(context, folio.id, {
    kind: "write-off", category: "", description: "Written off", bookingId: folio.bookingId, night: null, quantity: 1, amountKobo: subKobo(0, amountKobo), vatKobo: 0,
  });
  recordReduction(context, id, amountKobo, reason, approvalId);
}

const answerLine = (context: Writing, folioId: string, line: BillLine): string =>
  addEntry(context, folioId, { ...line, amountKobo: subKobo(0, line.amountKobo), vatKobo: subKobo(0, line.vatKobo) }, { answers: line.id });

export const withVat = ({ amountKobo, vatKobo }: BillLine): Kobo => addKobo(amountKobo, vatKobo);

export function voidLine(context: Writing, folioId: string, line: BillLine, reason: string, approvalId: string | null): void {
  recordReduction(context, answerLine(context, folioId, line), withVat(line), reason, approvalId);
}

/** The nights of a stay that are charged and not taken off again, each on its bill. */
function chargedNights(db: Db, bookingId: string): { folioId: string; line: BillLine }[] {
  const folios = db.prepare("SELECT DISTINCT folio_id FROM folio_entries WHERE booking_id = ? AND kind = 'room'").pluck().all(bookingId) as string[];
  return folios.flatMap((folioId) => linesOf(db, folioId)
    .filter((line) => line.charge === "posted" && line.counts && line.kind === "room" && line.bookingId === bookingId).map((line) => ({ folioId, line })));
}

/** What every night of a stay would come to at this rate. */
export function quoteRate(db: Db, bookingId: string, rateKobo: Kobo): { nights: number; totalKobo: Kobo } {
  const nights = [...nightsOn(db, { bookingId }), ...chargedNights(db, bookingId).map(({ line }) => line)].map(({ night }) => night!);
  return { nights: nights.length, totalKobo: addKobo(...nights.map((night) => addKobo(rateKobo, vatOn(db, rateKobo, night)))) };
}

/** Gives every night of a stay this rate. One that was charged already is answered, and charged again. */
export function setRate(
  context: Writing & { refuse(code: "ON_AN_INVOICE" | "BELOW_ZERO", message: string): AppError }, bookingId: string, rateKobo: Kobo,
): void {
  const { db, refuse } = context;
  const charged = chargedNights(db, bookingId);
  for (const { folioId, line } of charged) {
    if (line.invoiceNumber !== null) throw refuse("ON_AN_INVOICE", `${line.description} is on invoice ${line.invoiceNumber}. It needs a credit note first.`);
    answerLine(context, folioId, line);
    addEntry(context, folioId, { ...line, amountKobo: rateKobo, vatKobo: vatOn(db, rateKobo, line.night!) });
  }
  db.prepare("UPDATE room_nights SET rate_kobo = ? WHERE booking_id = ? AND charge <> 'dropped'").run(rateKobo, bookingId);
  for (const folioId of new Set(charged.map((each) => each.folioId))) mustNotBeBelowZero(context, findFolio(db, folioId)!);
}
