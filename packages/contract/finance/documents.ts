// What a receipt or an invoice said when it was handed over. It is saved whole, so a copy printed later is the same.
import { z } from "zod";
import { PAYMENT_METHODS } from "./payments.ts";

export const DOCUMENT_KINDS = ["receipt", "invoice"] as const;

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
  folioNumber: z.string(),
  /** A company's purchase order, or empty. */
  reference: z.string(),
  /** Null on a group's bill. */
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
  payments: z.array(z.object({ method: z.enum(PAYMENT_METHODS), reference: z.string(), amountKobo: z.int() })),
  /** The bill just after this payment, with the nights to come. The total includes the VAT. */
  vatKobo: z.int(),
  totalKobo: z.int(),
  paidKobo: z.int(),
  /** Below zero: paid over the bill. */
  dueKobo: z.int(),
});
export type Receipt = z.infer<typeof Receipt>;

export const Invoice = Issued.extend({
  kind: z.literal("invoice"),
  lines: z.array(z.object({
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
  /** What was paid towards this invoice, after earlier invoices of the same bill. */
  paidKobo: z.int(),
  dueKobo: z.int(),
});
export type Invoice = z.infer<typeof Invoice>;

export const Document = z.discriminatedUnion("kind", [Receipt, Invoice]);
export type Document = z.infer<typeof Document>;
