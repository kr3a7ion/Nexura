import { z } from "zod";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";
import { Night } from "./fields.ts";

/** The highest rate of each tax, in hundredths of a percent. */
const HIGHEST = { vat: 2500, withholding: 2000, consumption: 2000, tourismLevy: 2000 } as const;
export type TaxKind = keyof typeof HIGHEST;
export const TAX_KINDS = Object.keys(HIGHEST) as [TaxKind, ...TaxKind[]];

/** A change starts on a day that is not over. What is already on a bill keeps the tax it was charged with. */
export const setTax = command({
  name: "property.setTax",
  screens: ["tax-config"],
  input: z.strictObject({
    kind: z.enum(TAX_KINDS),
    /** In hundredths of a percent: 7.5% is 750. */
    rateBp: z.int().min(0, "A tax can't be below 0%."),
    from: Night,
  }).superRefine(({ kind, rateBp }, issue) => {
    if (rateBp > HIGHEST[kind]) issue.addIssue({ code: "custom", path: ["rateBp"], message: `Set a rate between 0% and ${HIGHEST[kind] / 100}%.` });
  }),
  result: z.object({ taxCodeId: z.string() }),
  refusals: { NOT_YOURS: 403, IN_THE_PAST: 422 },
});

/** Bills show the VAT rate, so everyone reads it. */
export const taxes = read({
  name: "property.taxes",
  screens: "everyone",
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({ kind: z.enum(TAX_KINDS), rateBp: z.int(), later: z.array(z.object({ from: z.string(), rateBp: z.int() })) })),
  }),
});
