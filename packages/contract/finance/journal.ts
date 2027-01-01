// The journal of many days, with the codes of the hotel's own books, and the file for the accountant's program.
import { z } from "zod";
import { command } from "../command.ts";
import { Night } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";
import { JournalLine, LEDGER_ACCOUNTS } from "./days.ts";

const SCREENS = ["accounting-export"];
const PERIOD = { from: Night, until: Night };

/** Gives an account of the journal the code that the accountant uses. It counts for what is exported from now on. */
export const setAccountCode = command({
  name: "finance.setAccountCode",
  screens: SCREENS,
  input: z.strictObject({
    account: z.enum(LEDGER_ACCOUNTS),
    code: z.string().trim().regex(/^\d[\d-]{1,11}$/, "Enter a code of 2 to 12 digits, dashes allowed."),
    version: z.int().positive(),
  }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, CHANGED: 409, /** `details.account` has it. */ CODE_TAKEN: 409 },
});

export const ledgerAccounts = read({
  name: "finance.ledgerAccounts",
  screens: SCREENS,
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ account: z.enum(LEDGER_ACCOUNTS), code: z.string(), version: z.int() })) }),
});

/** The journals of the closed days from one day until another. The open day is in finance.openDay. */
export const journal = read({
  name: "finance.journal",
  screens: SCREENS,
  query: z.object(PERIOD),
  result: z.object({ items: z.array(JournalLine.extend({ day: z.string(), /** Null: the account has no code, and the export is refused. */ code: z.string().nullable() })) }),
});

/** The same as a CSV file, which is written down, so it can be seen who took which days. Only closed days, which never change. */
export const exportJournal = command({
  name: "finance.exportJournal",
  screens: SCREENS,
  input: z.strictObject(PERIOD).refine(({ from, until }) => from <= until, { path: ["until"], message: "The last day can't be before the first." }),
  result: z.object({ fileName: z.string(), csv: z.string() }),
  refusals: { NOT_YOURS: 403, /** A day of the period is still open. */ NOT_CLOSED: 409, NOTHING_TO_EXPORT: 409, /** `details.account` */ NO_CODE: 409 },
});

/** The newest first. */
export const journalExports = read({
  name: "finance.journalExports",
  screens: SCREENS,
  query: PAGE,
  result: pageOf(z.object({ id: z.string(), from: z.string(), until: z.string(), lines: z.int(), at: z.int(), by: z.string() })),
});
