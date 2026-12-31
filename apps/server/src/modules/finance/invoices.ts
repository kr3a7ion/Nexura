import type { BillLine } from "@hms/contract/finance/bills";
import { addKobo, subKobo, type Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
import { linesOf, postedMoney } from "./bill.ts";
import { issue } from "./documents.ts";
import type { Folio, Writing } from "./folios.ts";

export const invoicesOf = (db: Db, folioId: string) =>
  db.prepare("SELECT id, number, total_kobo AS totalKobo, created_at AS at FROM documents WHERE folio_id = ? AND kind = 'invoice' ORDER BY n")
    .all(folioId) as { id: string; number: string; totalKobo: Kobo; at: number }[];

/** What was charged and is on no invoice yet. */
export function toInvoice(db: Db, folioId: string): { lines: BillLine[]; netKobo: Kobo; vatKobo: Kobo; totalKobo: Kobo } {
  const lines = linesOf(db, folioId).filter(({ charge, counts, invoiceNumber }) => charge === "posted" && counts && invoiceNumber === null);
  const netKobo = addKobo(...lines.map(({ amountKobo }) => amountKobo));
  const vatKobo = addKobo(...lines.map((line) => line.vatKobo));
  return { lines, netKobo, vatKobo, totalKobo: addKobo(netKobo, vatKobo) };
}

export function invoiceFolio(context: Writing, folio: Folio): { id: string; number: string } {
  const { db } = context;
  const { lines, ...money } = toInvoice(db, folio.id);
  // Money pays the earlier invoices first.
  const earlierKobo = addKobo(...invoicesOf(db, folio.id).map(({ totalKobo }) => totalKobo));
  const paidKobo = Math.min(money.totalKobo, Math.max(0, subKobo(postedMoney(db, { folioId: folio.id }).paidKobo, earlierKobo)));
  const invoice = issue(context, folio, money.totalKobo, {
    kind: "invoice", ...money, paidKobo, dueKobo: subKobo(money.totalKobo, paidKobo),
    lines: lines.map(({ description, guestName, night, quantity, amountKobo, vatKobo }) => (
      { description, guestName: guestName ?? "", night, quantity, amountKobo, vatKobo })),
  });
  const add = db.prepare("INSERT INTO invoice_entries (entry_id, invoice_id) VALUES (?, ?)");
  for (const { id } of lines) add.run(id, invoice.id);
  return invoice;
}
