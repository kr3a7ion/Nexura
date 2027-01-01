// Companies the hotel bills later: the city ledger.
import { z } from "zod";
import { Asked } from "../approvals/approvals.ts";
import { command } from "../command.ts";
import { TaxNumber } from "../contact.ts";
import { Id, Night } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";
import { Reason } from "./corrections.ts";
import { InvoiceNow } from "./documents.ts";
import { PaymentIn } from "./payments.ts";

const Details = z.strictObject({
  name: z.string().trim().min(1, "Enter the company's name.").max(120),
  contact: z.string().trim().min(1, "Enter who to send the bill to.").max(200),
  address: z.string().trim().max(200).default(""),
  tin: TaxNumber,
  /** The most it may owe at one time, with the nights still to come. */
  creditLimitKobo: z.int().positive("Set a credit limit above zero.").max(1_000_000_000_000),
  /** How many days after an invoice it has to pay. Invoices it already has keep the date they say. */
  termsDays: z.int().min(0, "Enter 0 days or more.").max(365, "Enter at most 365 days.").default(30),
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
  input: Details.extend({ accountId: Id, version: z.int().positive(), termsDays: Details.shape.termsDays.unwrap() }),
  result: z.object({ version: z.int() }),
  refusals: { ...REFUSALS, NO_SUCH_ACCOUNT: 404, /** `details.current` is the account now. */ CHANGED: 409 },
});

/** So much of what was charged on a bill, before VAT, can be tax withheld without a second person: 10%, the highest rate that fits a hotel. */
export const WITHHELD_LIMIT_BP = 1000;

/** What a company gives for the tax it withheld. One can cover several payments and bills, together up to its amount. */
const Certificate = z.strictObject({
  number: z.string().trim().max(60).regex(/[a-z0-9]/i, "Enter the number of the withholding tax certificate."),
  /** All of the tax on it. */
  amountKobo: z.int().positive("Enter the tax on the certificate.").max(1_000_000_000_000),
});
export type Certificate = z.output<typeof Certificate>;

const CERTIFICATE_REFUSALS = {
  /** It was entered before with another amount: `details.amountKobo`. */ OTHER_AMOUNT: 409,
  /** `details.leftKobo` is what it has left. */ CERTIFICATE_USED: 409,
} as const;

const part = z.int().min(0).max(1_000_000_000_000).default(0);
const total = (amounts: readonly number[]) => amounts.reduce((sum, amount) => sum + amount, 0);

/**
 * Money from a company, for one or more of its bills, with one receipt. Tax that it withheld settles its bills as money
 * does, once the hotel has the certificate for it. The two can come together or on different days. Each bill takes at most
 * what is owed on it, and on one bill the oldest invoice is paid first.
 */
export const receiveOnAccount = command({
  name: "finance.receiveOnAccount",
  screens: ["city-ledger"],
  input: z.strictObject({
    accountId: Id,
    payments: z.array(PaymentIn).max(5).default([]),
    certificate: Certificate.nullable().default(null),
    bills: z.array(z.strictObject({
      folioId: Id,
      paidKobo: part,
      withheldKobo: part,
      /** What the screen showed as left to pay on it. */
      dueKobo: z.int(),
    }).refine(({ paidKobo, withheldKobo }) => paidKobo + withheldKobo > 0, "Enter an amount above zero.")).min(1, "Choose what it pays for.").max(200)
      .refine((bills) => new Set(bills.map(({ folioId }) => folioId)).size === bills.length, "List each bill once."),
  }).refine(({ payments, bills }) => total(payments.map(({ amountKobo }) => amountKobo)) === total(bills.map(({ paidKobo }) => paidKobo)),
    { path: ["bills"], message: "The bills must add up to what the company paid." })
    .refine(({ certificate, bills }) => (certificate !== null) === bills.some(({ withheldKobo }) => withheldKobo > 0),
      { path: ["certificate"], message: "Tax withheld needs its certificate, and a certificate needs the tax on each bill." }),
  result: z.object({ receiptId: z.string(), receiptNumber: z.string() }),
  refusals: {
    NOT_YOURS: 403, NO_SUCH_ACCOUNT: 404, /** A bill is not this company's. */ NOT_THEIR_BILL: 409,
    /** `details.folioId` now asks for `details.dueKobo`. */ BILL_CHANGED: 409, TOO_MUCH: 422,
    /** More tax than WITHHELD_LIMIT_BP on bill `details.folioId`. Take the money by itself, and the tax with recordWithheld. */ TAX_TOO_HIGH: 409,
    ...CERTIFICATE_REFUSALS,
  },
});

const TAX_REFUSALS = { NO_SUCH_BILL: 404, NOT_YOURS: 403 } as const;

/** Tax withheld on one bill, without money. Above WITHHELD_LIMIT_BP of what was charged on it, all tax together, it needs a yes. */
export const recordWithheld = command({
  name: "finance.recordWithheld",
  screens: ["city-ledger"],
  input: z.strictObject({ folioId: Id, amountKobo: z.int().positive("Enter the tax withheld.").max(1_000_000_000_000), certificate: Certificate, reason: Reason }),
  result: Asked,
  refusals: { ...TAX_REFUSALS, /** Only a company withholds tax. */ NOT_A_COMPANY: 409, /** `details.mostKobo` is what is owed. */ TOO_MUCH: 409, ...CERTIFICATE_REFUSALS },
});

/**
 * Takes back the tax withheld that one receipt put on a bill, such as after a typing mistake. It always needs a yes. The
 * company owes it again, and the certificate can be used for it again.
 */
export const takeBackWithheld = command({
  name: "finance.takeBackWithheld",
  screens: ["city-ledger"],
  input: z.strictObject({ folioId: Id, /** From the payments of finance.bill. */ paymentId: Id, reason: Reason }),
  result: Asked,
  refusals: { ...TAX_REFUSALS, /** That payment is no tax withheld, or it is not on this bill any more. */ NO_SUCH_TAX: 409 },
});

/**
 * What a company owes, by how late it is. Together it is all that it owes. A line counts from the day it was first due, also
 * when a credit note took it off that invoice, or it went to another bill of the company.
 */
const Ages = z.object({
  /** Never on an invoice, with the nights to come. Below zero: it paid more than its invoices. */
  notInvoicedKobo: z.int(),
  notDueKobo: z.int(),
  /** 1 to 30 days after the invoice was due, and so on. */
  to30Kobo: z.int(), to60Kobo: z.int(), to90Kobo: z.int(), over90Kobo: z.int(),
});
export type Ages = z.infer<typeof Ages>;

export const accounts = read({
  name: "finance.accounts",
  screens: ["city-ledger", "finance-folio"],
  query: NOTHING,
  result: z.object({
    items: z.array(Details.extend({
      id: z.string(), number: z.string(), version: z.int(),
      /** All its bills, with the nights to come, less what was paid. */
      owedKobo: z.int(),
      ages: Ages,
      bills: z.array(z.object({ folioId: z.string(), number: z.string(), reference: z.string(), bookingNumber: z.string(), guestName: z.string(), dueKobo: z.int() })),
    })),
  }),
});

/** For whoever picks the company that pays. What it owes and for whom is for Finance. */
export const accountNames = read({
  name: "finance.accountNames",
  screens: ["check-in", "check-out", "folio", "finance-folio", "city-ledger"],
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ id: z.string(), number: z.string(), name: z.string() })) }),
});

/** What was charged to a company and what it paid, from one day until another, as its bills and the journal have it. */
export const statement = read({
  name: "finance.statement",
  screens: ["city-ledger"],
  query: z.object({ accountId: Id, from: Night, until: Night }),
  result: z.object({
    statement: z.object({
      number: z.string(), name: z.string(), address: z.string(), tin: z.string(),
      /** What it owed for what was charged before the first day. */
      openingKobo: z.int(),
      lines: z.array(z.object({
        day: z.string(),
        kind: z.enum(["charges", "payment", "tax withheld", "refund", "write-off"]),
        folioNumber: z.string(),
        /** The company's purchase order. */
        reference: z.string(),
        /** The receipt or the refund, or empty. */
        number: z.string(),
        /** Below zero when it owes less by it. */
        amountKobo: z.int(),
        /** What it owed after this line. */
        balanceKobo: z.int(),
      })),
      closingKobo: z.int(),
      /** As they are now, whatever the days: what is not paid yet, the oldest first. */
      invoices: z.array(InvoiceNow),
      ages: Ages,
    }).nullable(),
  }),
});
