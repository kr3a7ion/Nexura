import { z } from "zod";
import { command } from "../command.ts";
import { DEPARTMENT_IDS } from "../people/departments.ts";
import { NewPassword, NewUsername, PersonName } from "../people/fields.ts";
import { Night, RoomNumber } from "../property/fields.ts";
import { NewRoomType } from "../property/roomTypes.ts";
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
    /** When the hotel was last brought back from a backup, and the time it went back to: "Restored to 14:45". */
    restored: z.object({ at: z.int(), to: z.int() }).nullable(),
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
  refusals: { ALREADY_SET_UP: 409, WEAK_PASSWORD: 422 },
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

/** The day the hotel's books start on. Later, only closing a day moves it. */
export const setBusinessDate = command({
  name: "setup.setBusinessDate",
  needsToday: true,
  screens: ["hotel-config"],
  input: z.strictObject({ version: z.int().positive(), businessDate: Night }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, CHANGED: 409, ALREADY_SET_UP: 409, WRONG_DAY: 422 },
});

/** Every room type with its rooms, and one rate plan at the types' own prices. Sent again, it replaces them all. */
export const setRooms = command({
  name: "setup.setRooms",
  screens: ["hotel-config"],
  input: z.strictObject({
    types: z.array(NewRoomType.extend({ rooms: z.array(RoomNumber).min(1, "Add at least one room to every type.").max(500) }))
      .min(1, "Add at least one room type.").max(100),
  }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, ALREADY_SET_UP: 409, NAME_TAKEN: 409, ROOM_LISTED: 409 },
});

/** The last step of setup. */
export const finish = command({
  name: "setup.finish",
  screens: ["hotel-config"],
  input: z.strictObject({}),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, ALREADY_SET_UP: 409, NOT_READY: 422 },
});
