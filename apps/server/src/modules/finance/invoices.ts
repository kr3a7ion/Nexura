// Invoices: what goes on one, what is left to pay on it, and credit notes that take lines off.
import type { BillLine } from "@hms/contract/finance/bills";
import type { Invoice, InvoiceNow } from "@hms/contract/finance/documents";
import { addKobo, subKobo, type Kobo } from "@hms/contract/money";
import { businessDate } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights } from "../../kernel/nights.ts";
import { findAccount } from "./accounts.ts";
import { dueDates } from "./ages.ts";
import { linesOf, SETTLED, settledOn } from "./bill.ts";
import { issue } from "./documents.ts";
import type { Folio, Writing } from "./folios.ts";

/** The invoices of the bills, `f`, that `which` chooses. What was settled on a bill goes to its oldest invoice first. */
const invoicesWhere = (which: string) => `
  WITH issued AS (
    SELECT d.id, d.n, d.number, d.created_at AS at, d.business_date AS day, coalesce(d.content ->> '$.dueOn', d.business_date) AS dueOn,
           d.content ->> '$.to.name' AS "to", f.id AS folioId, f.number AS folioNumber, f.reference, f.account_id AS accountId, d.total_kobo AS totalKobo,
           (SELECT coalesce(sum(total_kobo), 0) FROM documents WHERE credits_id = d.id) AS creditedKobo, ${SETTLED} AS settledOnBill
    FROM documents d JOIN folios f ON f.id = d.folio_id WHERE d.kind = 'invoice' AND ${which}),
  counted AS (
    SELECT *, max(0, min(totalKobo - creditedKobo,
      settledOnBill - (sum(totalKobo - creditedKobo) OVER (PARTITION BY folioId ORDER BY n) - (totalKobo - creditedKobo)))) AS settledKobo
    FROM issued)
  SELECT *, totalKobo - creditedKobo - settledKobo AS dueKobo FROM counted`;

type Row = InvoiceNow & { n: number; settledOnBill: Kobo };
const shown = ({ n: _, settledOnBill: __, ...invoice }: Row): InvoiceNow => invoice;

/** The oldest first. */
export const invoicesOn = (db: Db, folioId: string) => (db.prepare(`${invoicesWhere("f.id = ?")} ORDER BY n`).all(folioId) as Row[]).map(shown);
export const invoicesOfAccount = (db: Db, accountId: string) => (db.prepare(`${invoicesWhere("f.account_id = ?")} ORDER BY n`).all(accountId) as Row[]).map(shown);

const SHOW = { all: "1", owing: "dueKobo > 0", companies: "accountId IS NOT NULL" };

/** The newest first. */
export function pageOfInvoices(db: Db, show: keyof typeof SHOW, after: string, limit: number): { items: InvoiceNow[]; next: string | null } {
  const rows = db.prepare(`${invoicesWhere("1")} WHERE ${SHOW[show]} AND (? = '' OR n < CAST(? AS INTEGER)) ORDER BY n DESC LIMIT ?`).all(after, after, limit + 1) as Row[];
  const page = rows.slice(0, limit);
  return { items: page.map(shown), next: rows.length > limit ? String(page.at(-1)!.n) : null };
}

function sumOf(lines: readonly BillLine[]): { netKobo: Kobo; vatKobo: Kobo; totalKobo: Kobo } {
  const netKobo = addKobo(...lines.map(({ amountKobo }) => amountKobo));
  const vatKobo = addKobo(...lines.map((line) => line.vatKobo));
  return { netKobo, vatKobo, totalKobo: addKobo(netKobo, vatKobo) };
}

const printed = (lines: readonly BillLine[], earlier?: ReadonlyMap<string, string>): Invoice["lines"] =>
  lines.map(({ id, description, guestName, night, quantity, amountKobo, vatKobo }) => {
    const dueOn = earlier?.get(id);
    return { description, guestName: guestName ?? "", night, quantity, amountKobo, vatKobo, ...(dueOn ? { dueOn } : {}) };
  });

/** A company's days to pay count once: lines that were due before keep that day, and only others get a new one. */
function dueOf(db: Db, accountId: string, lines: readonly BillLine[]): { earlier: Map<string, string>; dueOn: string } {
  const earlier = dueDates(db, accountId);
  const fresh = addNights(businessDate(db)!, findAccount(db, accountId)!.termsDays);
  return { earlier, dueOn: lines.map(({ id }) => earlier.get(id) ?? fresh).toSorted().at(-1)! };
}

/** What was charged and is on no invoice yet. */
export function toInvoice(db: Db, folioId: string): { lines: BillLine[]; netKobo: Kobo; vatKobo: Kobo; totalKobo: Kobo } {
  const lines = linesOf(db, folioId)
    .filter(({ kind, charge, counts, invoiceNumber }) => charge === "posted" && counts && invoiceNumber === null && kind !== "write-off");
  return { lines, ...sumOf(lines) };
}

export function invoiceFolio(context: Writing, folio: Folio): { id: string; number: string } {
  const { db } = context;
  const { lines, ...money } = toInvoice(db, folio.id);
  const earlierKobo = addKobo(...invoicesOn(db, folio.id).map(({ totalKobo, creditedKobo }) => subKobo(totalKobo, creditedKobo)));
  const paidKobo = Math.min(money.totalKobo, Math.max(0, subKobo(settledOn(db, folio.id), earlierKobo)));
  const due = folio.accountId === null ? null : dueOf(db, folio.accountId, lines);
  const invoice = issue(context, folio, money.totalKobo, {
    kind: "invoice", ...money, paidKobo, dueKobo: subKobo(money.totalKobo, paidKobo), lines: printed(lines, due?.earlier), ...(due ? { dueOn: due.dueOn } : {}),
  });
  const add = db.prepare("INSERT INTO invoice_entries (entry_id, invoice_id) VALUES (?, ?)");
  for (const { id } of lines) add.run(id, invoice.id);
  return invoice;
}

/** Takes these lines off an invoice. They had their tax when they were charged, and it is that tax that goes back. */
export function credit(context: Writing, folio: Folio, invoice: InvoiceNow, lines: readonly BillLine[], reason: string): { id: string; number: string } {
  const money = sumOf(lines);
  const creditNote = issue(context, folio, money.totalKobo, {
    kind: "credit note", ...money, lines: printed(lines), invoiceNumber: invoice.number, invoiceDate: invoice.day, reason,
  }, invoice.id);
  const take = context.db.prepare("UPDATE invoice_entries SET credit_note_id = ? WHERE invoice_id = ? AND entry_id = ?");
  for (const { id } of lines) take.run(creditNote.id, invoice.id, id);
  return creditNote;
}
