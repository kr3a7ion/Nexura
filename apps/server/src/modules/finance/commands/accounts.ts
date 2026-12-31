import crypto from "node:crypto";
import * as contract from "@hms/contract/finance/accounts";
import { nextNumber } from "../../../kernel/numbers.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { nameKey } from "../../guests/public.ts";
import { findAccount, reportAccount } from "../accounts.ts";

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
  const number = `CL-${String(nextNumber(db, "account")).padStart(3, "0")}`;
  db.prepare(`
    INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, created_at, created_by, updated_at)
    VALUES (@id, @number, @name, @key, @contact, @address, @tin, @creditLimitKobo, @now, @by, @now)`)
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
    UPDATE accounts SET name = @name, name_key = @key, contact = @contact, address = @address, tin = @tin, credit_limit_kobo = @creditLimitKobo,
      version = version + 1, updated_at = @now WHERE id = @id`).run({ ...input, id: accountId, key: nameKey(input.name), now });
  return { version: reportAccount(context, accountId, before) };
});

export const companyHandlers = [openAccount, changeAccount];
