import { z } from "zod";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";
import { read } from "../read.ts";
import { secret } from "../secret.ts";

export const KEY_SCREENS = ["check-in", "walk-in", "check-out", "in-house-guests", "key-card", "pin-management"];

/** What the guest gets at the desk. */
export const KeyChoice = z.strictObject({
  cards: z.int().min(0).max(4, "A stay has up to 4 cards.").default(1),
  /** A code to type on the door. */
  code: z.boolean().default(true),
}).refine(({ cards, code }) => cards > 0 || code, { path: ["code"], message: "Give the guest a key card or a door code." });
export type KeyChoice = z.output<typeof KeyChoice>;

/** Without the codes. security.showCode gives one. */
export const keys = read({
  name: "security.keys",
  screens: KEY_SCREENS,
  query: z.object({ bookingId: Id }),
  result: z.object({
    items: z.array(z.object({
      id: z.string(), roomId: z.string(), roomNumber: z.string(), kind: z.enum(["card", "code"]),
      /** It works until then, unless it was ended. */
      validUntil: z.int(), endedAt: z.int().nullable(), madeAt: z.int(), by: z.string(),
      /** Whether the lock knows of the key, or of its end. All but "done" are tried again without being asked. */
      lock: z.enum(["working", "offline", "failed", "done"]),
    })),
  }),
});

/** Only Front Office and hotel managers: Security sees that a code exists, not the code. The audit log says who looked. */
export const showCode = command({
  name: "security.showCode",
  screens: ["check-in", "walk-in", "check-out", "in-house-guests"],
  input: z.strictObject({ keyId: Id }),
  result: z.object({ code: secret(z.string()) }),
  refusals: { NO_SUCH_KEY: 404, /** The guest has left or moved. */ KEY_ENDED: 409 },
});
