import crypto from "node:crypto";
import * as contract from "@hms/contract/finance/accounts";
import { addKobo, formatNaira } from "@hms/contract/money";
import type { AppError } from "../../../kernel/appError.ts";
import { nextNumber } from "../../../kernel/numbers.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { approvable, type Doing } from "../../approvals/public.ts";
import { nameKey } from "../../guests/public.ts";
import { findAccount, reportAccount } from "../accounts.ts";
import { billMoney } from "../bill.ts";
import { findFolio, getFolio } from "../folios.ts";
import { allocate, paymentsOn, receive, sayTooMuch, type Lot } from "../payments.ts";
import { accountOf, isHighTax, taxLot } from "../withheld.ts";

/** Only Finance and managers, and one account for each company. */
function mustBeAllowed({ db, person, refuse }: Context<typeof contract.openAccount.refusals>, name: string, accountId: string | null): void {
  if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance opens and changes company accounts.");
  const other = db.prepare("SELECT id FROM accounts WHERE name_key = ? AND id IS NOT ?").pluck().get(nameKey(name), accountId) as string | undefined;
  if (other) throw refuse("ALREADY_THERE", `${name} already has an account.`, { field: "name", details: { accountId: other } });
}

const openAccount = handle(contract.openAccount, (input, context) => {
  const { db, now, person } = context;
  mustBeAllowed(context, input.name, null);
  const id = crypto.randomUUIDv7();
  const number = `CL-${nextNumber(db, "account").text}`;
  db.prepare(`
    INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, terms_days, created_at, created_by, updated_at)
    VALUES (@id, @number, @name, @key, @contact, @address, @tin, @creditLimitKobo, @termsDays, @now, @by, @now)`)
    .run({ ...input, id, number, key: nameKey(input.name), now, by: person.personId });
  reportAccount(context, id, null);
  return { accountId: id, number };
});

const changeAccount = handle(contract.changeAccount, ({ accountId, version, ...input }, context) => {
  const { db, now, refuse } = context;
  mustBeAllowed(context, input.name, accountId);
  const before = findAccount(db, accountId);
  if (!before) throw refuse("NO_SUCH_ACCOUNT", "There is no such account.");
  if (before.version !== version) throw refuse("CHANGED", "Someone else changed this account.", { details: { current: before } });
  db.prepare(`
    UPDATE accounts SET name = @name, name_key = @key, contact = @contact, address = @address, tin = @tin, credit_limit_kobo = @creditLimitKobo, terms_days = @termsDays,
      version = version + 1, updated_at = @now WHERE id = @id`).run({ ...input, id: accountId, key: nameKey(input.name), now });
  return { version: reportAccount(context, accountId, before) };
});

const mustBeFinance = ({ person, refuse }: Pick<Context, "person"> & { refuse(code: "NOT_YOURS", message: string): AppError }) => {
  if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance takes payments and tax certificates from a company.");
};

const receiveOnAccount = handle(contract.receiveOnAccount, ({ accountId, payments, certificate, bills }, context) => {
  const { db, refuse } = context;
  mustBeFinance(context);
  if (!findAccount(db, accountId)) throw refuse("NO_SUCH_ACCOUNT", "There is no such account.");
  const all = bills.map(({ folioId, paidKobo, withheldKobo, dueKobo: told }) => {
    const folio = findFolio(db, folioId);
    if (folio?.accountId !== accountId) throw refuse("NOT_THEIR_BILL", "A bill you chose is not this company's. Look at the account again.");
    const { dueKobo } = billMoney(db, { folioId });
    if (dueKobo !== told) throw refuse("BILL_CHANGED", `Bill ${folio.number} now asks for ${formatNaira(dueKobo)}. Look at the account again.`, { details: { folioId, dueKobo } });
    if (addKobo(paidKobo, withheldKobo) > dueKobo) throw refuse("TOO_MUCH", sayTooMuch(folio, dueKobo), { field: "bills" });
    if (withheldKobo > 0 && isHighTax(db, folioId, withheldKobo)) {
      throw refuse("TAX_TOO_HIGH", `The tax withheld on bill ${folio.number} would be more than 10% of what was charged on it. Take the money by itself. Then record the tax, and someone else says yes to it.`, { field: "bills", details: { folioId } });
    }
    return { folio, paidKobo, withheldKobo };
  });
  const lots: Lot[] = [];
  if (certificate) lots.push(taxLot(context, accountId, certificate, all.flatMap(({ folio, withheldKobo }) => (withheldKobo > 0 ? [{ folio, amountKobo: withheldKobo }] : []))));
  if (payments.length > 0) lots.push({ payments, parts: all.map(({ folio, paidKobo }) => ({ folio, amountKobo: paidKobo })).filter(({ amountKobo }) => amountKobo > 0) });
  const receipt = receive(context, accountOf(accountId), lots);
  return { receiptId: receipt.id, receiptNumber: receipt.number };
});

export const recordWithheld = approvable(contract.recordWithheld, {
  kind: "tax withheld",
  look({ folioId, amountKobo, certificate }, context) {
    mustBeFinance(context);
    const folio = getFolio(context, folioId);
    return { mustAsk: isHighTax(context.db, folioId, amountKobo), folioId, subject: folioId, amountKobo, detail: `${formatNaira(amountKobo)} of bill ${folio.number} settled as tax withheld, certificate ${certificate.number}` };
  },
  carryOut({ folioId, amountKobo, certificate }, context) {
    const { db, refuse } = context;
    const folio = getFolio(context, folioId);
    if (folio.accountId === null) throw refuse("NOT_A_COMPANY", `Bill ${folio.number} is not paid by a company.`);
    const mostKobo = Math.max(0, billMoney(db, { folioId }).dueKobo);
    if (amountKobo > mostKobo) throw refuse("TOO_MUCH", `Only ${formatNaira(mostKobo)} is still owed on bill ${folio.number}.`, { field: "amountKobo", details: { mostKobo } });
    receive(context, accountOf(folio.accountId), [taxLot(context, folio.accountId, certificate, [{ folio, amountKobo }])]);
  },
});

/** The tax that a payment still has on a bill. */
function taxOn({ db, refuse }: Pick<Doing<typeof contract.takeBackWithheld.refusals>, "db" | "refuse">, folioId: string, paymentId: string) {
  const tax = paymentsOn(db, folioId).find(({ id, method }) => id === paymentId && method === "tax withheld");
  if (!tax) throw refuse("NO_SUCH_TAX", "That tax is not on this bill any more. Look at the bill again.");
  return tax;
}

/** It is not held against the credit limit: the company owed it all the time. */
export const takeBackWithheld = approvable(contract.takeBackWithheld, {
  kind: "tax withheld",
  look({ folioId, paymentId }, context) {
    mustBeFinance(context);
    const folio = getFolio(context, folioId);
    const { amountKobo, reference } = taxOn(context, folioId, paymentId);
    return { mustAsk: true, folioId, subject: `${folioId} ${paymentId}`, amountKobo, detail: `Take ${formatNaira(amountKobo)} tax withheld off bill ${folio.number}, certificate ${reference}` };
  },
  carryOut({ folioId, paymentId }, context, approvalId) {
    allocate(context, paymentId, folioId, -taxOn(context, folioId, paymentId).amountKobo, { takenBackId: approvalId! });
  },
});

export const companyHandlers = [openAccount, changeAccount, receiveOnAccount, recordWithheld, takeBackWithheld];
