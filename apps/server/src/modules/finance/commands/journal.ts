import crypto from "node:crypto";
import * as contract from "@hms/contract/finance/journal";
import type { AppError } from "../../../kernel/appError.ts";
import { businessDate } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { accountCodes, csvOf, journalBetween } from "../journal.ts";

function mustBeFinance({ person, refuse }: Pick<Context, "person"> & { refuse(code: "NOT_YOURS", message: string): AppError }): void {
  if (person.role !== "MGT" && person.role !== "FIN") throw refuse("NOT_YOURS", "Only Finance and managers keep the codes and export the books.");
}

const setAccountCode = handle(contract.setAccountCode, ({ account, code, version }, context) => {
  const { db, changed, refuse } = context;
  mustBeFinance(context);
  const all = accountCodes(db);
  const { account: _, ...before } = all.find((each) => each.account === account)!;
  if (before.version !== version) throw refuse("CHANGED", "Someone else changed this code.", { details: { current: before } });
  const other = all.find((each) => each.code === code && each.account !== account);
  if (other) throw refuse("CODE_TAKEN", `Another account already has the code ${code}.`, { field: "code", details: { account: other.account } });
  db.prepare("UPDATE gl_accounts SET code = ?, version = version + 1 WHERE account = ?").run(code, account);
  const after = { code };
  changed({ topic: "days", record: "ledgerAccount", id: account, version: version + 1, before: { code: before.code }, after, central: after });
  return { version: version + 1 };
});

const exportJournal = handle(contract.exportJournal, ({ from, until }, context) => {
  const { db, now, person, changed, refuse } = context;
  mustBeFinance(context);
  const open = businessDate(db);
  if (open === null || until >= open) throw refuse("NOT_CLOSED", open === null ? "The hotel is not set up yet." : `${sayNight(open)} is not closed yet. Choose an earlier last day.`, { field: "until" });
  const lines = journalBetween(db, from, until);
  if (lines.length === 0) throw refuse("NOTHING_TO_EXPORT", "Nothing was charged or paid on those days.");
  const bare = lines.find(({ code }) => code === null);
  if (bare) throw refuse("NO_CODE", `The account "${bare.account}" has no code, so the file would not balance. Nothing was exported.`, { details: { account: bare.account } });
  const id = crypto.randomUUIDv7();
  const after = { from, until, lines: lines.length };
  db.prepare("INSERT INTO journal_exports (id, from_day, until_day, lines, created_at, created_by) VALUES (@id, @from, @until, @lines, @now, @by)")
    .run({ ...after, id, now, by: person.personId });
  changed({ topic: "days", record: "journalExport", id, version: 1, before: null, after, central: after });
  return { fileName: `journal-${from}-to-${until}.csv`, csv: csvOf(lines) };
});

export const journalHandlers = [setAccountCode, exportJournal];
