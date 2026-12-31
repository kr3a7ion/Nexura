import { z } from "zod";
import { NOTHING, read } from "../read.ts";

export const hotel = read({
  name: "settings.hotel",
  screens: "everyone",
  query: NOTHING,
  result: z.object({ name: z.string(), version: z.int() }),
});
