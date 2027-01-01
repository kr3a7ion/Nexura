// Making a bill lower, and giving money back. Each is one entry more: nothing on a bill is changed.
import { z } from "zod";
import { Asked } from "../approvals/approvals.ts";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";
import { BILL_REFUSALS, COMPANY_REFUSALS, Lines, NOT_BELOW_ZERO } from "./bills.ts";
import { PAYMENT_METHODS } from "./payments.ts";

/**
 * What may be taken off one stay without a second person, with VAT: ₦5,000. All discounts and voids of the stay count
 * together, on whichever bill they are, also those that a manager approved. It is the same for every role.
 */
export const DESK_LIMIT_KOBO = 500_000;

export const Reason = z.string().trim().min(3, "Say why.").max(200);
const amountKobo = z.int().positive("Enter an amount above zero.").max(1_000_000_000_000);

/** Takes an amount off what was charged. For nights still to come, change their rate. */
export const giveDiscount = command({
  name: "finance.giveDiscount",
  screens: ["folio", "check-out", "group-bookings", "finance-folio"],
  input: z.strictObject({ folioId: Id, /** With VAT, as the guest sees it. */ amountKobo, reason: Reason }),
  result: Asked,
  refusals: { ...BILL_REFUSALS, ...NOT_BELOW_ZERO },
});

/**
 * Takes lines off a bill, each with its VAT. They stay on it, marked. A cancellation or no-show fee, a write-off, and
 * anything on a bill that is closed, always needs a yes.
 */
export const voidCharge = command({
  name: "finance.voidCharge",
  screens: ["folio", "check-out", "group-bookings", "finance-folio"],
  input: z.strictObject({ folioId: Id, lineIds: Lines, /** As the screen showed it. */ totalKobo: z.int(), reason: Reason }),
  result: Asked,
  refusals: {
    NO_SUCH_BILL: 404,
    ...COMPANY_REFUSALS,
    ...NOT_BELOW_ZERO,
    /** Someone moved it or took it off, or it is on another bill. */
    NO_SUCH_LINE: 409,
    /** A night or an extra still to come. */
    NOT_CHARGED_YET: 409,
    ON_AN_INVOICE: 409,
    /** `details.totalKobo` is what the lines come to. */
    PRICE_CHANGED: 409,
  },
});

/**
 * Gives up what a guest or a company owes and will not pay. It always needs a yes. The charges, their VAT and the invoice
 * stay as they were. When the debt is paid after all, a void of the write-off brings it back.
 */
export const writeOff = command({
  name: "finance.writeOff",
  screens: ["finance-folio", "city-ledger"],
  input: z.strictObject({ folioId: Id, amountKobo, reason: Reason }),
  result: Asked,
  refusals: { NO_SUCH_BILL: 404, /** Only Finance and managers. */ NOT_YOURS: 403, /** `details.mostKobo` is what is charged and not paid. */ TOO_MUCH: 409 },
});

/** Asks to give back money that was paid above a bill. It always needs a yes, and then waits to be handed over. */
export const askRefund = command({
  name: "finance.askRefund",
  screens: ["folio", "check-out", "cancellation", "reservation-search", "arrivals", "group-bookings", "finance-folio", "city-ledger", "refund-processing"],
  input: z.strictObject({ folioId: Id, amountKobo, reason: Reason }),
  result: Asked,
  refusals: { NO_SUCH_BILL: 404, /** Only Finance gives money back to a company. */ NOT_YOURS: 403, /** `details.mostKobo` */ TOO_MUCH: 409 },
});

/** Records that the money was handed over. Finance pays any refund, the front desk only those of guests in house. */
export const markRefundPaid = command({
  name: "finance.markRefundPaid",
  screens: ["folio", "check-out", "finance-folio", "refund-processing"],
  input: z.strictObject({
    refundId: Id,
    /** The way it was paid, or a bank transfer, which leaves a trace. */
    method: z.enum(PAYMENT_METHODS),
    /** Needed unless it is cash. */
    reference: z.string().trim().max(60).default(""),
  }).refine(({ method, reference }) => method === "cash" || reference !== "", { path: ["reference"], message: "Enter the reference so the refund can be found." }),
  result: z.object({}),
  refusals: { NO_SUCH_REFUND: 404, ALREADY_PAID: 409, NOT_YOURS: 403, /** For example cash for what came by card. */ OTHER_METHOD: 422 },
});

/** Approved refunds that nobody handed over yet, the oldest first. */
export const refundsToPay = read({
  name: "finance.refundsToPay",
  screens: ["check-out", "refund-processing"],
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      id: z.string(), number: z.string(), folioId: z.string(), folioNumber: z.string(), payerName: z.string(),
      amountKobo: z.int(), method: z.enum(PAYMENT_METHODS), at: z.int(),
    })),
  }),
});
