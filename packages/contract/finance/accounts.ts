// Companies the hotel bills later: the city ledger.
import { z } from "zod";
import { command } from "../command.ts";
import { TaxNumber } from "../contact.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";

const Details = z.strictObject({
  name: z.string().trim().min(1, "Enter the company's name.").max(120),
  contact: z.string().trim().min(1, "Enter who to send the bill to.").max(200),
  address: z.string().trim().max(200).default(""),
  tin: TaxNumber,
  /** The most it may owe at one time, with the nights still to come. */
  creditLimitKobo: z.int().positive("Set a credit limit above zero.").max(1_000_000_000_000),
});
export type AccountDetails = z.output<typeof Details>;

/** `ALREADY_THERE`: `details.accountId` is the account the company has. */
const REFUSALS = { NOT_YOURS: 403, ALREADY_THERE: 409 } as const;

export const openAccount = command({
  name: "finance.openAccount",
  screens: ["city-ledger"],
  input: Details,
  result: z.object({ accountId: z.string(), number: z.string() }),
  refusals: REFUSALS,
});

/** A lower limit does not undo what the company owes already. */
export const changeAccount = command({
  name: "finance.changeAccount",
  screens: ["city-ledger"],
  input: Details.extend({ accountId: Id, version: z.int().positive() }),
  result: z.object({ version: z.int() }),
  refusals: { ...REFUSALS, NO_SUCH_ACCOUNT: 404, /** `details.current` is the account now. */ CHANGED: 409 },
});

export const accounts = read({
  name: "finance.accounts",
  screens: ["city-ledger", "check-in", "check-out", "folio", "finance-folio", "invoices"],
  query: NOTHING,
  result: z.object({
    items: z.array(Details.extend({
      id: z.string(), number: z.string(), version: z.int(),
      /** All its bills, with the nights to come, less what was paid. */
      owedKobo: z.int(),
      bills: z.array(z.object({ folioId: z.string(), number: z.string(), reference: z.string(), bookingNumber: z.string(), guestName: z.string(), dueKobo: z.int() })),
    })),
  }),
});
