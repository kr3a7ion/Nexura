// Companies the hotel bills later, and how much each may owe.
import type { AccountDetails } from "@hms/contract/finance/accounts";
import { formatNaira, subKobo } from "@hms/contract/money";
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

const ACCOUNT = "SELECT id, number, version, name, contact, address, tin, credit_limit_kobo AS creditLimitKobo FROM accounts";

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
