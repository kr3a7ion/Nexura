import { z } from "zod";
import { command } from "../command.ts";

export const setHotelName = command({
  name: "settings.setHotelName",
  screens: ["properties-settings"],
  input: z.strictObject({
    /** The version the form was opened with. */
    version: z.int().positive(),
    name: z.string().trim().min(1, "Enter the hotel's name.").max(80, "Use 80 letters or fewer."),
  }),
  result: z.object({ version: z.int() }),
  refusals: { CHANGED: 409 },
});
