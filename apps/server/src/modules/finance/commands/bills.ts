import * as contract from "@hms/contract/finance/bills";
import { addKobo, formatNaira, mulKobo } from "@hms/contract/money";
import type { z } from "zod";
import { businessDate } from "../../../kernel/businessDate.ts";
import { vatOn } from "../../../kernel/tax.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { mustBeWithinCredit } from "../accounts.ts";
import { billMoney } from "../bill.ts";
import { addEntry } from "../entries.ts";
import { getFolio, isOpen, mustBeOpen, type Folio } from "../folios.ts";
import { invoiceFolio, toInvoice } from "../invoices.ts";
import { takePayment as take } from "../payments.ts";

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

export const billHandlers = [postCharge, postLateCharge, takePayment, issueInvoice];
