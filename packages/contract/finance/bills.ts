import { z } from "zod";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";
import { PAGE, pageOf, read } from "../read.ts";
import { Document, DOCUMENT_KINDS, InvoiceNow } from "./documents.ts";
import { PAYMENT_METHODS, PaymentIn, SETTLED_BY } from "./payments.ts";

/** The screens where a bill is shown. */
export const BILL_SCREENS = ["folio", "check-in", "check-out", "group-bookings", "finance-folio", "city-ledger", "invoices", "credit-notes"];

export const CHARGE_CATEGORIES = ["Room", "Restaurant", "Bar", "Laundry", "Minibar", "Telephone", "Transport", "Hall", "Extras", "Other"] as const;
export const PAYERS = ["guest", "group", "company"] as const;

/** `NOT_OPEN`: the booking or the group has ended. */
export const BILL_REFUSALS = { NO_SUCH_BILL: 404, NOT_OPEN: 409 } as const;
export const COMPANY_REFUSALS = { /** `details.leftKobo` is what the company may still owe more. */ OVER_CREDIT_LIMIT: 409 } as const;
export const NOT_BELOW_ZERO = {
  /** What was taken off a bill would be more than what is charged on it and on no invoice. */
  BELOW_ZERO: 409,
} as const;

const Charge = z.strictObject({
  folioId: Id,
  category: z.enum(CHARGE_CATEGORIES),
  description: z.string().trim().min(1, "Say what it is for.").max(120),
  quantity: z.int().min(1).max(10_000).default(1),
  /** The price of one, before VAT. */
  unitKobo: z.int().positive("Enter an amount above zero.").max(10_000_000_000),
  /** What the guest was told it costs, with VAT. */
  totalKobo: z.int().positive(),
});
const Charged = z.object({ entryId: z.string(), /** What the bill now asks for. */ dueKobo: z.int() });
const CHARGE_REFUSALS = { NO_SUCH_BILL: 404, ...COMPANY_REFUSALS, /** `details.totalKobo` is the price with VAT. */ PRICE_CHANGED: 409 } as const;

/** A charge on a bill, with its VAT. A wrong one is not changed or deleted. */
export const postCharge = command({
  name: "finance.postCharge",
  screens: ["folio", "check-out", "in-house-guests", "group-bookings", "finance-folio"],
  input: Charge,
  result: Charged,
  refusals: { ...CHARGE_REFUSALS, NOT_OPEN: 409 },
});

/** Something that is found after the guest has checked out. It goes on the closed bill, and Finance collects it. */
export const postLateCharge = command({
  name: "finance.postLateCharge",
  screens: ["folio", "finance-folio"],
  input: Charge,
  result: Charged,
  refusals: { ...CHARGE_REFUSALS, NOT_DEPARTED: 409 },
});

/**
 * Money onto a guest's, group's or company's bill. One receipt covers all of `payments`, such as part cash and part card.
 * On a company's bill, and on one whose booking or group has ended, only what is still owed.
 */
export const takePayment = command({
  name: "finance.takePayment",
  screens: ["folio", "check-in", "check-out", "group-bookings", "finance-folio", "city-ledger"],
  input: z.strictObject({
    folioId: Id,
    payments: z.array(PaymentIn).min(1, "Enter the amount paid.").max(5),
    /** What the screen showed as left to pay. If another desk took money meanwhile, this is refused. */
    dueKobo: z.int(),
  }),
  result: z.object({ receiptId: z.string(), receiptNumber: z.string(), dueKobo: z.int() }),
  /** `NOT_YOURS`: only Finance takes money from a company. */
  refusals: { ...BILL_REFUSALS, NOT_YOURS: 403, /** `details.dueKobo` is what is left to pay now. */ BILL_CHANGED: 409, TOO_MUCH: 422 },
});

export const Lines = z.array(z.string().min(1).max(100)).min(1, "Choose at least one line.").max(1000)
  .refine((ids) => new Set(ids).size === ids.length, "List each line once.");
const Moving = {
  /** From finance.bill. */
  lineIds: Lines,
  /** What the lines come to, with VAT, as the screen showed it. */
  totalKobo: z.int(),
};
const MOVED = {
  totalKobo: z.int(),
  /** What the guest had already paid for them, which goes along. */
  paidKobo: z.int(),
};
const MOVING_REFUSALS = {
  /** What stays would be too little for the tax withheld on that bill. Take the tax back first. */ TAX_TOO_HIGH: 409,
  ...BILL_REFUSALS,
  ...COMPANY_REFUSALS,
  ...NOT_BELOW_ZERO,
  /** The bill, or a line on it, is not for this guest. */
  NOT_THEIR_BILL: 409,
  /** Someone moved it, or it is on another bill. */
  NO_SUCH_LINE: 409,
  /** It takes a credit note now. */
  ON_AN_INVOICE: 409,
  /** `details.totalKobo` is what the lines come to now. */
  PRICE_CHANGED: 409,
} as const;

/** Moves lines to another bill that may pay for the same guest: their own, their group's, or a company's. */
export const moveCharges = command({
  name: "finance.moveCharges",
  screens: ["folio", "check-out", "group-bookings", "finance-folio"],
  input: z.strictObject({ folioId: Id, toFolioId: Id, ...Moving })
    .refine(({ folioId, toFolioId }) => folioId !== toFolioId, { path: ["toFolioId"], message: "Choose another bill." }),
  result: z.object(MOVED),
  refusals: MOVING_REFUSALS,
});

/**
 * Lets a company pay for lines of a guest's own bill, against its purchase order. The company then owes what the guest
 * has not paid. Nights to come count towards its credit limit, and go on its bill when they are due.
 */
export const billCompany = command({
  name: "finance.billCompany",
  screens: ["check-in", "check-out", "folio", "finance-folio", "city-ledger"],
  input: z.strictObject({
    bookingId: Id,
    accountId: Id,
    /** The purchase order or letter. A new one gets a bill of its own. */
    reference: z.string().trim().min(1, "Enter the purchase order number.").max(60),
    ...Moving,
  }),
  result: z.object({ folioId: z.string(), number: z.string(), ...MOVED }),
  refusals: { ...MOVING_REFUSALS, NO_SUCH_BOOKING: 404, NO_SUCH_ACCOUNT: 404, /** The guest has paid for all of it. */ NOTHING_TO_MOVE: 409 },
});

/** Everything charged so far that is on no invoice yet. Nights to come are not on it. */
export const issueInvoice = command({
  name: "finance.issueInvoice",
  screens: ["folio", "check-out", "group-bookings", "finance-folio", "city-ledger", "invoices"],
  input: z.strictObject({ folioId: Id, /** As the screen showed it. */ totalKobo: z.int() }),
  result: z.object({ invoiceId: z.string(), invoiceNumber: z.string() }),
  refusals: { NO_SUCH_BILL: 404, NOTHING_TO_INVOICE: 409, /** `details.totalKobo` is what the invoice would come to now. */ BILL_CHANGED: 409 },
});

const BillLine = z.object({
  /** For moveCharges. A grouped line on a screen sends the ids of all its lines. */
  id: z.string(),
  kind: z.enum(["room", "extra", "charge", "cancellation fee", "no-show fee", "discount", "write-off"]),
  category: z.string(),
  description: z.string(),
  /** Whose stay it is for. Null for a group's own charge. */
  bookingId: z.string().nullable(),
  bookingNumber: z.string().nullable(),
  guestName: z.string().nullable(),
  night: z.string().nullable(),
  quantity: z.int(),
  /** Before VAT. Below zero when it takes another line off. */
  amountKobo: z.int(),
  vatKobo: z.int(),
  /** "planned": a night or an extra still to come. */
  charge: z.enum(["planned", "posted"]),
  /** False for a line that was moved away or taken off, and for the one that did so. Together they are zero. */
  counts: z.boolean(),
  /** The bill it went to. */
  movedTo: z.string().nullable(),
  invoiceNumber: z.string().nullable(),
  /** Why it takes something off the bill: of a discount or a write-off, and of the line that voids another. */
  reason: z.string().nullable(),
  /** Null while planned. */
  at: z.int().nullable(),
  by: z.string().nullable(),
});
export type BillLine = z.infer<typeof BillLine>;

/** One bill, with the nights to come. The total is the sum of its lines and their VAT. */
export const bill = read({
  name: "finance.bill",
  screens: BILL_SCREENS,
  query: z.object({ folioId: Id }),
  result: z.object({
    bill: z.object({
      id: z.string(), number: z.string(),
      payer: z.enum(PAYERS), payerName: z.string(), accountId: z.string().nullable(),
      /** A company's purchase order, or empty. */
      reference: z.string(),
      bookingId: z.string().nullable(), groupId: z.string().nullable(),
      lines: z.array(BillLine),
      netKobo: z.int(), vatKobo: z.int(), totalKobo: z.int(), paidKobo: z.int(),
      /** Below zero: to give back. */
      dueKobo: z.int(),
      payments: z.array(z.object({
        id: z.string(),
        /** The part that is on this bill. */
        amountKobo: z.int(),
        method: z.enum(SETTLED_BY), reference: z.string(), by: z.string(), at: z.int(),
        /** Null for money taken before the server made receipts. */
        receiptId: z.string().nullable(), receiptNumber: z.string().nullable(),
        /** The guest paid it on their own bill, and it came along when lines were moved. */
        cameFrom: z.string().nullable(),
      })),
      /** Money to give back, which is off the bill since it was approved. */
      refunds: z.array(z.object({
        id: z.string(), number: z.string(), amountKobo: z.int(), method: z.enum(PAYMENT_METHODS), at: z.int(),
        /** Null until it is handed over. */
        paidAt: z.int().nullable(), paidBy: z.string().nullable(), reference: z.string(),
      })),
      invoices: z.array(InvoiceNow),
      /** What issueInvoice would come to now. */
      toInvoiceKobo: z.int(),
    }).nullable(),
  }),
});

/** Receipts, invoices or credit notes, the newest first. */
export const documents = read({
  name: "finance.documents",
  screens: BILL_SCREENS,
  query: PAGE.extend({ kind: z.enum(DOCUMENT_KINDS) }),
  result: pageOf(z.object({
    id: z.string(), number: z.string(), at: z.int(), to: z.string(),
    /** Null on a receipt for a company's account. */
    folioId: z.string().nullable(), folioNumber: z.string().nullable(), totalKobo: z.int(),
  })),
});

/** A receipt, an invoice or a credit note as it was handed over, to print a copy. */
export const document = read({
  name: "finance.document",
  screens: BILL_SCREENS,
  query: z.object({ documentId: Id }),
  result: z.object({ document: Document.nullable() }),
});
