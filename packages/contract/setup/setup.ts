import { z } from "zod";
import { command } from "../command.ts";
import { DEPARTMENT_IDS } from "../people/departments.ts";
import { NewPassword, NewUsername, PersonName } from "../people/fields.ts";
import { NOTHING, read } from "../read.ts";
import { secret } from "../secret.ts";

/** What the first screen needs, before anyone has signed in. */
export const start = read({
  name: "setup.start",
  screens: "public",
  query: NOTHING,
  result: z.object({
    hotelName: z.string(),
    /** False on a new server: show first-run setup, and create the owner. */
    hasOwner: z.boolean(),
    /** False while a manager still has to finish setup. */
    isSetUp: z.boolean(),
    /** For the epoch header, until the live stream gives it. */
    epoch: z.string(),
  }),
});

/** The first step of setup. It works once, on a server with no people, and signs the owner in as a manager. */
export const createOwner = command({
  name: "setup.createOwner",
  screens: "public",
  input: z.strictObject({ name: PersonName, username: NewUsername, password: NewPassword }),
  result: z.object({ /** For the owner's safe. Shown once. */ resetCode: secret(z.string()) }),
  refusals: { ALREADY_SET_UP: 409, WEAK_PASSWORD: 422, BUSY: 429 },
});

/** Chooses the departments this hotel has. The ones every hotel has are always on. */
export const setDepartments = command({
  name: "setup.setDepartments",
  screens: ["hotel-config"],
  input: z.strictObject({
    /** The hotel's version when the form was opened. */
    version: z.int().positive(),
    departments: z.array(z.enum(DEPARTMENT_IDS)).min(1, "Choose at least one department."),
  }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, CHANGED: 409, DEPARTMENT_IN_USE: 422 },
});

/** The last step of setup. */
export const finish = command({
  name: "setup.finish",
  screens: ["hotel-config"],
  input: z.strictObject({}),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, ALREADY_SET_UP: 409, NOT_READY: 422 },
});
