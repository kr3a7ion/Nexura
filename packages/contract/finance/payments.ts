import { z } from "zod";

export const PAYMENT_METHODS = ["cash", "card", "transfer"] as const;

/** Also the tax that a company withheld: it settles a bill, but no money came in. */
export const SETTLED_BY = [...PAYMENT_METHODS, "tax withheld"] as const;

/** Money a guest hands over. */
export const PaymentIn = z.strictObject({
  amountKobo: z.int().positive("Enter the amount paid.").max(1_000_000_000_000),
  method: z.enum(PAYMENT_METHODS),
  /** From the card machine or the bank. */
  reference: z.string().trim().max(60).default(""),
}).refine(({ method, reference }) => method === "cash" || reference !== "", {
  path: ["reference"], message: "Enter the reference so the payment can be matched.",
});
export type PaymentIn = z.output<typeof PaymentIn>;
