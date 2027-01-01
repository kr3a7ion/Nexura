// Invoices after they were handed over: what is still to pay on them, and credit notes that take lines off.
import { z } from "zod";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";
import { PAGE, pageOf, read } from "../read.ts";
import { Lines } from "./bills.ts";
import { InvoiceNow } from "./documents.ts";

/**
 * Takes lines off an invoice, with a credit note. The invoice itself never changes. The lines stay on the bill and are on
 * no invoice, so they can then be moved, voided, or put on a new invoice. The credit note alone makes nobody owe less: what
 * does, such as a void, asks for a yes as always.
 */
export const creditInvoice = command({
  name: "finance.creditInvoice",
  screens: ["invoices", "credit-notes", "finance-folio", "city-ledger"],
  input: z.strictObject({
    invoiceId: Id,
    /** From finance.bill: lines with this invoice's number. */
    lineIds: Lines,
    /** What the lines come to, with VAT, as the screen showed it. */
    totalKobo: z.int().positive("A credit note must be above zero."),
    reason: z.string().trim().min(3, "Say why.").max(200),
  }),
  result: z.object({ creditNoteId: z.string(), creditNoteNumber: z.string() }),
  refusals: {
    /** Only Finance and managers. */ NOT_YOURS: 403,
    NO_SUCH_INVOICE: 404,
    /** It is not on this invoice, or a credit note took it off already. */ NO_SUCH_LINE: 409,
    /** `details.totalKobo` is what the lines come to. */ PRICE_CHANGED: 409,
    /** More would be left as discounts on the invoice than as charges. Credit those too. */ BELOW_ZERO: 409,
  },
});

/** The newest first. */
export const invoices = read({
  name: "finance.invoices",
  screens: ["invoices", "finance-folio", "city-ledger"],
  query: PAGE.extend({ show: z.enum(["all", "owing", "companies"]).default("all") }),
  result: pageOf(InvoiceNow),
});
