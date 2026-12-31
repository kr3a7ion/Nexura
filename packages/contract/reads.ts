import { devices } from "./it/devices.ts";
import { me, roles, staff } from "./people/reads.ts";
import type { Read } from "./read.ts";
import { hotel } from "./settings/hotel.ts";
import { start } from "./setup/setup.ts";

/** Everything a screen can read, apart from the live stream and the server's health. */
export const reads: readonly Read[] = [start, me, staff, roles, devices, hotel];
