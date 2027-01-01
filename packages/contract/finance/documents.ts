// What a receipt or an invoice said when it was handed over. It is saved whole, so a copy printed later is the same.
import { z } from "zod";
import { SETTLED_BY } from "./payments.ts";

export const DOCUMENT_KINDS = ["receipt", "invoice", "credit note"] as const;

const Issued = z.object({
  number: z.string(),
  at: z.int(),
  /** The day in the hotel's books. */
  businessDate: z.string(),
  by: z.string(),
  /** Whatever the hotel left empty is empty here, and is left off the paper. */
  hotel: z.object({
    name: z.string(), legalName: z.string(), address: z.string(), phone: z.string(), email: z.string(), tin: z.string(),
    bankName: z.string(), bankAccountName: z.string(), bankAccountNo: z.string(),
  }),
  /** Who pays: the company, the group, the company on the guest's profile, or the guest. */
  to: z.object({ name: z.string(), address: z.string(), tin: z.string() }),
  /** Empty on a receipt for a company's account. */
  folioNumber: z.string(),
  /** A company's purchase order, or empty. */
  reference: z.string(),
  /** Null on a group's bill, and for a company's account. */
  stay: z.object({
    bookingNumber: z.string(), guestName: z.string(), arrival: z.string(), departure: z.string(), roomType: z.string(),
    /** Empty before a room is given. */
    rooms: z.array(z.string()),
  }).nullable(),
});

export const Receipt = Issued.extend({
  kind: z.literal("receipt"),
  /** "deposit" is the first money on a booking whose guest has not arrived. */
  purpose: z.enum(["deposit", "part payment", "paid in full"]),
  amountKobo: z.int(),
  payments: z.array(z.object({ method: z.enum(SETTLED_BY), reference: z.string(), amountKobo: z.int() })),
  /** Only on a receipt for a company's account: what each bill got of it. */
  bills: z.array(z.object({ folioNumber: z.string(), reference: z.string(), amountKobo: z.int() })).optional(),
  /** The bill just after this payment, or those bills together, with the nights to come. The total includes the VAT. */
  vatKobo: z.int(),
  totalKobo: z.int(),
  paidKobo: z.int(),
  /** Below zero: paid over the bill. */
  dueKobo: z.int(),
});
export type Receipt = z.infer<typeof Receipt>;

const Lines = {
  lines: z.array(z.object({
    /** Only for a line that was due before, on an earlier invoice to the same company: that day still counts. */
    dueOn: z.string().optional(),
    description: z.string(),
    /** Whose stay it is for. Empty for a group's own charge. */
    guestName: z.string(),
    night: z.string().nullable(),
    quantity: z.int(),
    amountKobo: z.int(),
    vatKobo: z.int(),
  })),
  netKobo: z.int(),
  vatKobo: z.int(),
  totalKobo: z.int(),
};

export const Invoice = Issued.extend({
  kind: z.literal("invoice"),
  ...Lines,
  /** The last day for a company to pay. */
  dueOn: z.string().optional(),
  /** What was paid towards this invoice, after earlier invoices of the same bill. */
  paidKobo: z.int(),
  dueKobo: z.int(),
});
export type Invoice = z.infer<typeof Invoice>;

/** Takes lines off an invoice, with the tax they were charged with. Its amounts are above zero. */
export const CreditNote = Issued.extend({
  kind: z.literal("credit note"),
  ...Lines,
  invoiceNumber: z.string(),
  invoiceDate: z.string(),
  reason: z.string(),
});
export type CreditNote = z.infer<typeof CreditNote>;

export const Document = z.discriminatedUnion("kind", [Receipt, Invoice, CreditNote]);
export type Document = z.infer<typeof Document>;

/** An invoice and what became of it. On one bill, money pays the oldest invoice first. */
export const InvoiceNow = z.object({
  id: z.string(), number: z.string(), at: z.int(),
  /** The day in the books. */
  day: z.string(),
  /** The last day to pay. */
  dueOn: z.string(),
  to: z.string(), folioId: z.string(), folioNumber: z.string(),
  /** A company's purchase order, or empty. */
  reference: z.string(),
  /** The company that pays, or null. */
  accountId: z.string().nullable(),
  totalKobo: z.int(),
  /** Taken off by credit notes. */
  creditedKobo: z.int(),
  /** Paid, withheld as tax, or written off. */
  settledKobo: z.int(),
  /** What is left. */
  dueKobo: z.int(),
});
export type InvoiceNow = z.infer<typeof InvoiceNow>;
