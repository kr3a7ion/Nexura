import { z } from "zod";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";

/** Makes the browser that sends this a known device, and names it. Wrong passwords elsewhere cannot lock anyone out here. */
export const registerDevice = command({
  name: "it.registerDevice",
  screens: ["device-management"],
  input: z.strictObject({ name: z.string().trim().min(2, "Give the device a name.").max(60, "Use 60 letters or fewer.") }),
  result: z.object({ deviceId: z.string() }),
  refusals: { NOT_YOURS: 403, NAME_TAKEN: 409, ALREADY_REGISTERED: 409 },
});

/** For a device that is lost, sold or given away. Everyone signed in on it is signed out. */
export const removeDevice = command({
  name: "it.removeDevice",
  screens: ["device-management"],
  input: z.strictObject({ deviceId: z.string().min(1).max(64) }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, NO_SUCH_DEVICE: 404 },
});

export const devices = read({
  name: "it.devices",
  screens: ["device-management"],
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), registeredAt: z.int(), isThisOne: z.boolean() })) }),
});
