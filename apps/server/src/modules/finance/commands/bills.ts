import * as contract from "@hms/contract/finance/bills";
import { creditInvoice as creditContract } from "@hms/contract/finance/invoices";
import { addKobo, formatNaira, mulKobo } from "@hms/contract/money";
import type { z } from "zod";
import { businessDate } from "../../../kernel/businessDate.ts";
import { vatOn } from "../../../kernel/tax.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { mustBeWithinCredit } from "../accounts.ts";
import { billMoney, linesOf } from "../bill.ts";
import { withVat } from "../corrections.ts";
import { addEntry } from "../entries.ts";
import { findFolio, getFolio, isOpen, mustBeOpen, type Folio } from "../folios.ts";
import { credit, invoiceFolio, invoicesOn, toInvoice } from "../invoices.ts";
import { sayTooMuch, takePayment as take } from "../payments.ts";

function charge(context: Context<Omit<typeof contract.postCharge.refusals, "NO_SUCH_BILL" | "NOT_OPEN">>, folio: Folio, input: z.output<typeof contract.postCharge.input>) {
  const { db, refuse } = context;
  const { category, description, quantity, unitKobo } = input;
  const amountKobo = mulKobo(unitKobo, quantity);
  const vatKobo = vatOn(db, amountKobo, businessDate(db)!);
  const totalKobo = addKobo(amountKobo, vatKobo);
  if (totalKobo !== input.totalKobo) {
    throw refuse("PRICE_CHANGED", `With VAT this comes to ${formatNaira(totalKobo)}. Tell the guest first.`, { details: { totalKobo } });
  }
  const entryId = addEntry(context, folio.id, { kind: "charge", category, description, bookingId: folio.bookingId, night: null, quantity, amountKobo, vatKobo });
  if (folio.accountId !== null) mustBeWithinCredit(context, folio.accountId, totalKobo);
  return { entryId, dueKobo: billMoney(db, { folioId: folio.id }).dueKobo };
}

const postCharge = handle(contract.postCharge, (input, context) => {
  const folio = getFolio(context, input.folioId);
  mustBeOpen(context, folio);
  return charge(context, folio, input);
});

const postLateCharge = handle(contract.postLateCharge, (input, context) => {
  const folio = getFolio(context, input.folioId);
  if (!context.db.prepare("SELECT 1 FROM bookings WHERE id = ? AND status = 'departed'").get(folio.bookingId)) {
    throw context.refuse("NOT_DEPARTED", `The guest of bill ${folio.number} has not checked out. Post an ordinary charge.`);
  }
  return charge(context, folio, { ...input, description: `${input.description}, after check-out` });
});

const takePayment = handle(contract.takePayment, ({ folioId, payments, dueKobo: told }, context) => {
  const { db, person, refuse } = context;
  const folio = getFolio(context, folioId);
  if (folio.accountId !== null && person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance takes payments from a company.");
  const { dueKobo } = billMoney(db, { folioId });
  if (dueKobo !== told) {
    throw refuse("BILL_CHANGED", `Bill ${folio.number} now asks for ${formatNaira(dueKobo)}. Look at it before you take money.`, { details: { dueKobo } });
  }
  const isEnded = !isOpen(db, folio);
  if (isEnded && dueKobo <= 0) throw refuse("NOT_OPEN", `Bill ${folio.number} is closed, and nothing is owed on it.`);
  if ((isEnded || folio.accountId !== null) && addKobo(...payments.map(({ amountKobo }) => amountKobo)) > dueKobo) {
    throw refuse("TOO_MUCH", sayTooMuch(folio, dueKobo), { field: "payments" });
  }
  const receipt = take(context, folio, payments);
  return { receiptId: receipt.id, receiptNumber: receipt.number, dueKobo: billMoney(db, { folioId }).dueKobo };
});

const issueInvoice = handle(contract.issueInvoice, ({ folioId, totalKobo: told }, context) => {
  const { db, refuse } = context;
  const folio = getFolio(context, folioId);
  const { lines, totalKobo } = toInvoice(db, folioId);
  if (lines.length === 0) throw refuse("NOTHING_TO_INVOICE", `Bill ${folio.number} has nothing new to put on an invoice.`);
  if (totalKobo !== told) {
    throw refuse("BILL_CHANGED", `The invoice would now come to ${formatNaira(totalKobo)}. Look at the bill again.`, { details: { totalKobo } });
  }
  const { id, number } = invoiceFolio(context, folio);
  return { invoiceId: id, invoiceNumber: number };
});

const creditInvoice = handle(creditContract, ({ invoiceId, lineIds, totalKobo: told, reason }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance makes credit notes.");
  const folioId = db.prepare("SELECT folio_id FROM documents WHERE id = ? AND kind = 'invoice'").pluck().get(invoiceId) as string | undefined;
  if (!folioId) throw refuse("NO_SUCH_INVOICE", "There is no such invoice.");
  const invoice = invoicesOn(db, folioId).find(({ id }) => id === invoiceId)!;
  const on = linesOf(db, folioId).filter(({ invoiceNumber }) => invoiceNumber === invoice.number);
  const lines = on.filter(({ id }) => lineIds.includes(id));
  if (lines.length < lineIds.length) throw refuse("NO_SUCH_LINE", `A line you chose is not on invoice ${invoice.number} any more. Look at the bill again.`);
  const totalKobo = addKobo(...lines.map(withVat));
  if (totalKobo !== told) throw refuse("PRICE_CHANGED", `These lines come to ${formatNaira(totalKobo)}.`, { details: { totalKobo } });
  if (totalKobo > addKobo(...on.map(withVat))) throw refuse("BELOW_ZERO", `Invoice ${invoice.number} would then have more discounts than charges. Credit those discounts as well.`);
  const { id, number } = credit(context, findFolio(db, folioId)!, invoice, lines, reason);
  return { creditNoteId: id, creditNoteNumber: number };
});

export const billHandlers = [postCharge, postLateCharge, takePayment, issueInvoice, creditInvoice];
