import * as contract from "@hms/contract/finance/bills";
import { addKobo, formatNaira, mulKobo } from "@hms/contract/money";
import { businessDate } from "../../../kernel/businessDate.ts";
import { vatOn } from "../../../kernel/tax.ts";
import { handle } from "../../../runner/handler.ts";
import { mustBeWithinCredit } from "../accounts.ts";
import { billMoney } from "../bill.ts";
import { addEntry } from "../entries.ts";
import { getFolio, isOpen, mustBeOpen } from "../folios.ts";
import { invoiceFolio, toInvoice } from "../invoices.ts";
import { takePayment as take } from "../payments.ts";

const postCharge = handle(contract.postCharge, ({ folioId, category, description, quantity, unitKobo, totalKobo: told }, context) => {
  const { db, refuse } = context;
  const folio = getFolio(context, folioId);
  mustBeOpen(context, folio);
  const amountKobo = mulKobo(unitKobo, quantity);
  const vatKobo = vatOn(db, amountKobo, businessDate(db)!);
  const totalKobo = addKobo(amountKobo, vatKobo);
  if (totalKobo !== told) {
    throw refuse("PRICE_CHANGED", `With VAT this comes to ${formatNaira(totalKobo)}. Tell the guest first.`, { details: { totalKobo } });
  }
  const entryId = addEntry(context, folioId, { kind: "charge", category, description, bookingId: folio.bookingId, night: null, quantity, amountKobo, vatKobo });
  if (folio.accountId !== null) mustBeWithinCredit(context, folio.accountId, totalKobo);
  return { entryId, dueKobo: billMoney(db, { folioId }).dueKobo };
});

const takePayment = handle(contract.takePayment, ({ folioId, payments, dueKobo: told }, context) => {
  const { db, person, refuse } = context;
  const folio = getFolio(context, folioId);
  if (folio.accountId !== null && person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance takes payments from a company.");
  const { dueKobo } = billMoney(db, { folioId });
  if (dueKobo !== told) {
    throw refuse("BILL_CHANGED", `Bill ${folio.number} now asks for ${formatNaira(dueKobo)}. Look at it before you take money.`, { details: { dueKobo } });
  }
  if (!isOpen(db, folio)) {
    if (dueKobo <= 0) throw refuse("NOT_OPEN", `Bill ${folio.number} is closed, and nothing is owed on it.`);
    if (addKobo(...payments.map(({ amountKobo }) => amountKobo)) > dueKobo) throw refuse("TOO_MUCH", `Only ${formatNaira(dueKobo)} is still owed.`, { field: "payments" });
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

export const billHandlers = [postCharge, takePayment, issueInvoice];
