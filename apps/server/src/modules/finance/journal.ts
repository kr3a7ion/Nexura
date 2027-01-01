// The journal of many days, as the accountant's program takes it.
import type { JOURNAL_PARTS, JournalLine, LEDGER_ACCOUNTS } from "@hms/contract/finance/days";
import { fromKobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";

export type Account = (typeof LEDGER_ACCOUNTS)[number];
export interface CodedLine extends JournalLine {
  day: string;
  /** Null when somebody took the account out of the list. */
  code: string | null;
}

/** What was saved when each day was closed, with the codes of today. */
export const journalBetween = (db: Db, from: string, until: string) => db.prepare(`
  SELECT l.day, l.part, l.account, g.code, l.debit_kobo AS debitKobo, l.credit_kobo AS creditKobo
  FROM journal_lines l LEFT JOIN gl_accounts g ON g.account = l.account WHERE l.day BETWEEN ? AND ? ORDER BY l.day, l.rowid`).all(from, until) as CodedLine[];

/** In the order of their codes. */
export const accountCodes = (db: Db) => db.prepare("SELECT account, code, version FROM gl_accounts ORDER BY code").all() as { account: Account; code: string; version: number }[];

const NAMES: Record<Account, string> = {
  cash: "Cash", card: "Card machine", bank: "Bank", guestLedger: "Guest ledger", companies: "Company accounts", advanceDeposits: "Advance deposits",
  withholdingTax: "Withholding tax receivable", refundsToPay: "Refunds to pay", vat: "VAT", rooms: "Rooms", restaurant: "Restaurant", bar: "Bar",
  laundry: "Laundry", other: "Other income", cancellations: "Cancellation income", discounts: "Discounts given", writeOffs: "Write-offs",
};
const PARTS: Record<(typeof JOURNAL_PARTS)[number], string> = {
  charges: "Charges and what was taken off", payments: "Payments", refunds: "Refunds", deposits: "Deposits",
};

/** No cell holds what someone typed, so none needs quotes, or could run as a formula. Each reference balances by itself. */
export function csvOf(lines: readonly CodedLine[]): string {
  const amount = (kobo: number) => (kobo === 0 ? "" : fromKobo(kobo).toFixed(2));
  const rows = lines.map(({ day, part, account, code, debitKobo, creditKobo }) =>
    [day, `${day}-${part}`, code, NAMES[account], PARTS[part], amount(debitKobo), amount(creditKobo)]);
  return [["Date", "Reference", "Account code", "Account", "Description", "Debit", "Credit"], ...rows].map((row) => `${row.join(",")}\r\n`).join("");
}
