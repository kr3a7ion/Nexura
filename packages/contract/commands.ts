import type { Command } from "./command.ts";
import { setHotelName } from "./settings/setHotelName.ts";

/** Every command there is. The server does not start unless it can carry out each one. */
export const commands: readonly Command[] = [setHotelName];
