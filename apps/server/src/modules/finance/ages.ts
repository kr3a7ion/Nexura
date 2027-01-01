// How late the debts of a company are. Each line counts from the day it was first due, so a credit note and a new invoice
// do not make an old debt look new.
import type { Ages } from "@hms/contract/finance/accounts";
import { addKobo, subKobo, type Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
import { addNights } from "../../kernel/nights.ts";
import { settledOn } from "./bill.ts";

interface Line {
  id: string;
  folioId: string;
  /** Of the invoice it is on now. */
  n: number | null;
  /** Null: it was never on an invoice to this company. */
  dueOn: string | null;
  kobo: Kobo;
}

/** What was charged to a company and counts. The line may have come from other bills, and been on other invoices. */
const linesOfAccount = (db: Db, accountId: string) => db.prepare(`
  WITH RECURSIVE came (id, origin) AS (
    SELECT e.id, e.id FROM folio_entries e JOIN folios f ON f.id = e.folio_id
    WHERE f.account_id = @accountId AND e.kind NOT IN ('vat', 'write-off') AND e.answers_id IS NULL AND NOT EXISTS (SELECT 1 FROM folio_entries WHERE answers_id = e.id)
    UNION ALL
    SELECT came.id, e.moved_from_id FROM came JOIN folio_entries e ON e.id = came.origin WHERE e.moved_from_id IS NOT NULL),
  due (id, due_on) AS (
    SELECT came.id, min(coalesce(d.content ->> '$.dueOn', d.business_date))
    FROM came JOIN invoice_entries i ON i.entry_id = came.origin JOIN documents d ON d.id = i.invoice_id JOIN folios f ON f.id = d.folio_id
    WHERE f.account_id = @accountId GROUP BY came.id)
  SELECT e.id, e.folio_id AS folioId, due.due_on AS dueOn, e.amount_kobo + coalesce((SELECT amount_kobo FROM folio_entries WHERE of_entry_id = e.id), 0) AS kobo,
         (SELECT d.n FROM invoice_entries i JOIN documents d ON d.id = i.invoice_id WHERE i.entry_id = e.id AND i.credit_note_id IS NULL) AS n
  FROM (SELECT DISTINCT id FROM came) c JOIN folio_entries e ON e.id = c.id LEFT JOIN due ON due.id = e.id`).all({ accountId }) as Line[];

/** When each line of a company was first due, if it ever was on an invoice. */
export const dueDates = (db: Db, accountId: string) =>
  new Map(linesOfAccount(db, accountId).flatMap(({ id, dueOn }) => (dueOn === null ? [] : [[id, dueOn] as const])));

const LAST = "9999-12-31";

/** Money pays the oldest invoice first, then what is on none, and within each the lines that were due first. */
export function agesOf(db: Db, accountId: string, owedKobo: Kobo, today: string): Ages {
  const owed: { dueOn: string; kobo: Kobo }[] = [];
  for (const [folioId, lines] of Map.groupBy(linesOfAccount(db, accountId), (line) => line.folioId)) {
    let settledKobo = settledOn(db, folioId);
    const invoices = [...Map.groupBy(lines, ({ n }) => n ?? Infinity)].toSorted(([a], [b]) => (a < b ? -1 : 1));
    for (const [, its] of invoices) {
      const totalKobo = addKobo(...its.map(({ kobo }) => kobo));
      let leftKobo = subKobo(totalKobo, Math.min(totalKobo, Math.max(0, settledKobo)));
      settledKobo = subKobo(settledKobo, totalKobo);
      // What is left is of the lines that were due last.
      const byDay = [...Map.groupBy(its, ({ dueOn }) => dueOn ?? LAST)].toSorted(([a], [b]) => (a > b ? -1 : 1));
      for (const [dueOn, those] of byDay) {
        const kobo = Math.min(leftKobo, Math.max(0, addKobo(...those.map((line) => line.kobo))));
        if (dueOn !== LAST) owed.push({ dueOn, kobo });
        leftKobo = subKobo(leftKobo, kobo);
      }
    }
  }
  /** What was due so many days ago, or longer. */
  const late = (days: number) => addKobo(...owed.filter(({ dueOn }) => addNights(dueOn, days) <= today).map(({ kobo }) => kobo));
  const dueKobo = addKobo(...owed.map(({ kobo }) => kobo));
  return {
    notInvoicedKobo: subKobo(owedKobo, dueKobo), notDueKobo: subKobo(dueKobo, late(1)),
    to30Kobo: subKobo(late(1), late(31)), to60Kobo: subKobo(late(31), late(61)), to90Kobo: subKobo(late(61), late(91)), over90Kobo: late(91),
  };
}
