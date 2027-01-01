// The clock of the server computer, which can be wrong: a flat battery, or someone who sets it.
import { z } from "zod";
import { command } from "../command.ts";
import { CHECKED, TypedPassword } from "../people/fields.ts";
import { NOTHING, read } from "../read.ts";

/**
 * Says that the time on the server computer is right. When it is wrong, someone sets the computer's clock, and the
 * server goes on by itself. The next day is then closed by a manager. The person types their own password again.
 */
export const confirmClock = command({
  name: "it.confirmClock",
  screens: ["check-in", "night-audit", "device-management"],
  input: z.strictObject({ /** The time the screen showed, in milliseconds since 1970. */ pcTime: z.int(), password: TypedPassword }),
  result: z.object({}),
  refusals: {
    ...CHECKED,
    /**
     * Only a manager, unless the server was off, and for at most a month. While it knows the time, or when the
     * computer shows an earlier time than it last knew, the computer is likely to be wrong.
     */
    NOT_YOURS: 403,
    /** `details.pcTime` is what the computer says now. */
    CLOCK_CHANGED: 409,
    NOT_IN_DOUBT: 409,
  },
});

/** Every screen shows a warning while the clock is in doubt. */
export const clock = read({
  name: "it.clock",
  screens: "everyone",
  query: NOTHING,
  result: z.object({
    isSure: z.boolean(),
    /** False when the server started with a clock in doubt. Then what depends on the day is refused (CLOCK_IN_DOUBT). */
    isDaySure: z.boolean(),
    /** The time the server works with. */
    now: z.int(),
    pcTime: z.int(),
  }),
});
