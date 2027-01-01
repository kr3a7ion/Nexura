import { accountNames as accountNamesRead, accounts as accountsRead, statement as statementRead } from "@hms/contract/finance/accounts";
import * as contract from "@hms/contract/finance/bills";
import { closedDays as closedDaysRead, openDay as openDayRead } from "@hms/contract/finance/days";
import { refundsToPay as refundsToPayRead } from "@hms/contract/finance/corrections";
import { invoices as invoicesRead } from "@hms/contract/finance/invoices";
import * as journalReads from "@hms/contract/finance/journal";
import { addKobo } from "@hms/contract/money";
import { businessDate, hotelDay, workingDay } from "../../kernel/businessDate.ts";
import { waitsForManager } from "../../kernel/clock.ts";
import type { Db } from "../../kernel/db.ts";
import { nightsBetween } from "../../kernel/nights.ts";
import { answer } from "../../runner/reader.ts";
import { accountLines, allAccounts, findAccount } from "./accounts.ts";
import { agesOf } from "./ages.ts";
import { billMoney, extrasOn, linesOf, nightsOn } from "./bill.ts";
import { blockersOf, closesFrom, journalOf, nightsToCharge, roomsOn, savedJournal } from "./days.ts";
import { findDocument } from "./documents.ts";
import { findFolio, payerNameOf, payerOf } from "./folios.ts";
import { invoicesOfAccount, invoicesOn, pageOfInvoices, toInvoice } from "./invoices.ts";
import { accountCodes, journalBetween } from "./journal.ts";
import { paymentsOn } from "./payments.ts";
import { refundsOn, unpaidRefunds } from "./refunds.ts";

const bill = answer(contract.bill, ({ folioId }, { db }) => {
  const folio = findFolio(db, folioId);
  if (!folio) return { bill: null };
  return {
    bill: {
      ...folio, payer: payerOf(folio), payerName: payerNameOf(db, folioId),
      lines: linesOf(db, folioId), ...billMoney(db, { folioId }),
      payments: paymentsOn(db, folioId), refunds: refundsOn(db, folioId), invoices: invoicesOn(db, folioId), toInvoiceKobo: toInvoice(db, folioId).totalKobo,
    },
  };
});

const documents = answer(contract.documents, ({ kind, limit, after }, { db }) => {
  const rows = db.prepare(`
    SELECT d.id, d.n, d.number, d.created_at AS at, d.content ->> '$.to.name' AS "to", d.folio_id AS folioId, f.number AS folioNumber, d.total_kobo AS totalKobo
    FROM documents d LEFT JOIN folios f ON f.id = d.folio_id WHERE d.kind = ? AND (? = '' OR d.n < CAST(? AS INTEGER)) ORDER BY d.n DESC LIMIT ?`)
    .all(kind, after, after, limit + 1) as { id: string; n: number; number: string; at: number; to: string; folioId: string | null; folioNumber: string | null; totalKobo: number }[];
  const page = rows.slice(0, limit);
  return { items: page.map(({ n: _, ...item }) => item), next: rows.length > limit ? String(page.at(-1)!.n) : null };
});

const document = answer(contract.document, ({ documentId }, { db }) => ({ document: findDocument(db, documentId) }));

/** What a company owes, how late it is, and the bills with something to pay or to give back. All bills at once: there can be thousands. */
function owedBy(db: Db, accountId: string, today: string) {
  const bills = db.prepare(`
    SELECT f.id AS folioId, f.number, f.reference, b.number AS bookingNumber, g.name AS guestName,
           (SELECT coalesce(sum(amount_kobo), 0) FROM folio_entries WHERE folio_id = f.id)
             - (SELECT coalesce(sum(amount_kobo), 0) FROM payment_allocations WHERE folio_id = f.id) AS dueKobo
    FROM folios f JOIN bookings b ON b.id = f.booking_id JOIN guests g ON g.id = b.guest_id
    WHERE f.account_id = ? ORDER BY f.created_at, f.number`)
    .all(accountId) as { folioId: string; number: string; reference: string; bookingNumber: string; guestName: string; dueKobo: number }[];
  const billOf = new Map(bills.map((each) => [each.folioId, each]));
  for (const { folioId, amountKobo, vatKobo } of [...nightsOn(db, { accountId }), ...extrasOn(db, { accountId })]) {
    const bill = billOf.get(folioId)!;
    bill.dueKobo = addKobo(bill.dueKobo, amountKobo, vatKobo);
  }
  const owedKobo = addKobo(...bills.map(({ dueKobo }) => dueKobo));
  return { owedKobo, ages: agesOf(db, accountId, owedKobo, today), bills: bills.filter(({ dueKobo }) => dueKobo !== 0) };
}

const accounts = answer(accountsRead, (_query, { db, now }) => ({
  items: allAccounts(db).map((account) => ({ ...account, ...owedBy(db, account.id, workingDay(db, now)) })),
}));

const accountNames = answer(accountNamesRead, (_query, { db }) => ({ items: allAccounts(db).map(({ id, number, name }) => ({ id, number, name })) }));

const statement = answer(statementRead, ({ accountId, from, until }, { db, now }) => {
  const account = findAccount(db, accountId);
  if (!account) return { statement: null };
  const { number, name, address, tin } = account;
  const invoices = invoicesOfAccount(db, accountId).filter(({ dueKobo }) => dueKobo > 0);
  return { statement: { number, name, address, tin, ...accountLines(db, accountId, from, until), invoices, ages: owedBy(db, accountId, workingDay(db, now)).ages } };
});

const invoices = answer(invoicesRead, ({ show, limit, after }, { db }) => pageOfInvoices(db, show, after, limit));

const journal = answer(journalReads.journal, ({ from, until }, { db }) => ({ items: journalBetween(db, from, until) }));
const ledgerAccounts = answer(journalReads.ledgerAccounts, (_query, { db }) => ({ items: accountCodes(db) }));

const journalExports = answer(journalReads.journalExports, ({ limit, after }, { db }) => {
  const items = db.prepare(`
    SELECT e.id, e.from_day AS "from", e.until_day AS until, e.lines, e.created_at AS at, s.name AS "by"
    FROM journal_exports e JOIN staff s ON s.id = e.created_by WHERE ? = '' OR e.id < ? ORDER BY e.id DESC LIMIT ?`)
    .all(after, after, limit + 1) as { id: string; from: string; until: string; lines: number; at: number; by: string }[];
  const page = items.slice(0, limit);
  return { items: page, next: items.length > limit ? page.at(-1)!.id : null };
});

const refundsToPay = answer(refundsToPayRead, (_query, { db }) => ({
  items: unpaidRefunds(db).map(({ id, number, folioId, amountKobo, method, at }) => (
    { id, number, folioId, folioNumber: findFolio(db, folioId)!.number, payerName: payerNameOf(db, folioId), amountKobo, method, at })),
}));

const openDay = answer(openDayRead, (_query, { db, now }) => {
  const day = businessDate(db);
  if (day === null) return { day: null };
  const charged = nightsToCharge(db, day);
  const stays = new Set(charged.map(({ bookingId }) => bookingId));
  const lines = [...stays].flatMap((bookingId) => nightsOn(db, { bookingId })).filter(({ night }) => night! <= day);
  return {
    day: {
      day, closesFrom: closesFrom(day), waitsForManager: waitsForManager(db), daysBehind: Math.max(0, nightsBetween(day, hotelDay(now)).length - 1), blockers: blockersOf(db, day),
      toCharge: { nights: lines.length, amountKobo: addKobo(...lines.map(({ amountKobo }) => amountKobo)), vatKobo: addKobo(...lines.map(({ vatKobo }) => vatKobo)) },
      rooms: roomsOn(db, day), journal: journalOf(db, day),
    },
  };
});

const closedDays = answer(closedDaysRead, ({ limit, after }, { db }) => {
  const rows = db.prepare(`
    SELECT d.day, d.closed_at AS closedAt, s.name AS closedBy, d.is_late AS isLate, d.owed_kobo AS owedKobo, d.rooms_sold AS sold, d.rooms_to_sell AS toSell
    FROM business_days d JOIN staff s ON s.id = d.closed_by WHERE ? = '' OR d.day < ? ORDER BY d.day DESC LIMIT ?`)
    .all(after, after, limit + 1) as { day: string; closedAt: number; closedBy: string; isLate: 0 | 1; owedKobo: number; sold: number; toSell: number }[];
  const page = rows.slice(0, limit);
  return {
    items: page.map(({ sold, toSell, isLate, ...day }) => ({ ...day, isLate: isLate === 1, rooms: { sold, toSell }, journal: savedJournal(db, day.day) })),
    next: rows.length > limit ? page.at(-1)!.day : null,
  };
});

export const financeReaders = [bill, documents, document, accounts, accountNames, statement, invoices, refundsToPay, openDay, closedDays, journal, ledgerAccounts, journalExports];
