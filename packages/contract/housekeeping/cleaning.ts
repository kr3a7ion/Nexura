import { z } from "zod";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";

/** A guest can be given a room that is clean or inspected. */
export const CLEANING_STATES = ["dirty", "cleaning", "clean", "inspected"] as const;

export const setCleaning = command({
  name: "housekeeping.setCleaning",
  screens: ["hk-board", "hk-inspection"],
  input: z.strictObject({ roomId: Id, state: z.enum(CLEANING_STATES) }),
  result: z.object({}),
  refusals: { NO_SUCH_ROOM: 404 },
});
