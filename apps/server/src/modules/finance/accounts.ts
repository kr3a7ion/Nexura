// Companies the hotel bills later, and how much each may owe.
import type { AccountDetails, statement } from "@hms/contract/finance/accounts";
import { addKobo, formatNaira, subKobo, type Kobo } from "@hms/contract/money";
import type { z } from "zod";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import { withoutDetails } from "../../kernel/privacy.ts";
import type { Context } from "../../runner/handler.ts";
import { billMoney } from "./bill.ts";

interface Account extends AccountDetails {
  id: string;
  number: string;
  version: number;
}

const ACCOUNT = "SELECT id, number, version, name, contact, address, tin, credit_limit_kobo AS creditLimitKobo, terms_days AS termsDays FROM accounts";

export const findAccount = (db: Db, id: string) => db.prepare(`${ACCOUNT} WHERE id = ?`).get(id) as Account | undefined;
export const allAccounts = (db: Db) => db.prepare(`${ACCOUNT} ORDER BY name_key`).all() as Account[];

const recordOf = ({ id: _, version: __, ...account }: Account, before?: Account | null) =>
  withoutDetails<Omit<Account, "id" | "version">>(account, ["contact"], before);

export function reportAccount({ db, changed }: Pick<Context, "db" | "changed">, id: string, before: Account | null): number {
  const account = findAccount(db, id)!;
  changed({
    topic: "bills", record: "account", id, version: account.version,
    before: before && recordOf(before), after: recordOf(account, before), central: recordOf(account),
  });
  return account.version;
}

/** Look after adding to a company's bill: everything it owes counts, also the nights still to come. What adds no debt is never refused. */
export function mustBeWithinCredit({ db, refuse }: { db: Db; refuse(code: "OVER_CREDIT_LIMIT", message: string, extra?: Extra): AppError }, accountId: string, addedKobo: number): void {
  if (addedKobo <= 0) return;
  const { name, creditLimitKobo } = findAccount(db, accountId)!;
  const { dueKobo } = billMoney(db, { accountId });
  if (dueKobo <= creditLimitKobo) return;
  const leftKobo = Math.max(0, subKobo(creditLimitKobo, subKobo(dueKobo, addedKobo)));
  throw refuse("OVER_CREDIT_LIMIT", `Over ${name}'s credit limit of ${formatNaira(creditLimitKobo)}. It may owe ${formatNaira(leftKobo)} more.`, { details: { leftKobo } });
}

type Statement = NonNullable<z.output<typeof statement.result>["statement"]>;

/** What made a company owe more or less, a line for each bill and day, payment and refund. What only moved between its bills is not one. */
export function accountLines(db: Db, accountId: string, from: string, until: string): Pick<Statement, "openingKobo" | "lines" | "closingKobo"> {
  const all = db.prepare(`
    SELECT day, kind, folioNumber, reference, number, sum(kobo) AS amountKobo FROM (
      SELECT e.business_date AS day, CASE e.kind WHEN 'write-off' THEN 'write-off' ELSE 'charges' END AS kind, f.number AS folioNumber, f.reference, '' AS number, e.amount_kobo AS kobo
      FROM folio_entries e JOIN folios f ON f.id = e.folio_id WHERE f.account_id = @accountId AND e.business_date <= @until
      UNION ALL
      SELECT a.business_date, CASE WHEN r.id IS NOT NULL THEN 'refund' WHEN p.method = 'tax withheld' THEN p.method ELSE 'payment' END, f.number, f.reference, coalesce(r.number, d.number, ''), -a.amount_kobo
      FROM payment_allocations a JOIN folios f ON f.id = a.folio_id JOIN payments p ON p.id = a.payment_id LEFT JOIN documents d ON d.id = p.receipt_id LEFT JOIN refunds r ON r.id = a.refund_id
      WHERE f.account_id = @accountId AND a.business_date <= @until)
    GROUP BY day, kind, folioNumber, reference, number HAVING sum(kobo) <> 0 ORDER BY day, kind <> 'charges', number, folioNumber`)
    .all({ accountId, until }) as Omit<Statement["lines"][number], "balanceKobo">[];
  let balanceKobo = addKobo(...all.filter(({ day }) => day < from).map(({ amountKobo }) => amountKobo));
  const openingKobo = balanceKobo;
  const lines = all.filter(({ day }) => day >= from).map((line) => {
    balanceKobo = addKobo(balanceKobo, line.amountKobo);
    return { ...line, balanceKobo };
  });
  return { openingKobo, lines, closingKobo: balanceKobo };
}
