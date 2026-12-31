import { z } from "zod";
import { command } from "../command.ts";
import { secret } from "../secret.ts";
import { LEVELS } from "./departments.ts";
import { NewUsername, PersonId, PersonName, RoleCode, Screen } from "./fields.ts";

/** A rule about who may do what to whom. The message says which. */
const RULES = { NOT_YOURS: 403, NO_SUCH_PERSON: 404 } as const;

const temporary = z.object({ personId: PersonId, username: z.string(), /** Shown once. */ temporaryPassword: secret(z.string()) });

/** Adds a person to the staff list, with a sign-in. */
export const createUser = command({
  name: "people.createUser",
  screens: ["user-management"],
  input: z.strictObject({ name: PersonName, username: NewUsername, role: RoleCode }),
  result: temporary,
  refusals: { ...RULES, USERNAME_TAKEN: 409, DEPARTMENT_OFF: 422 },
});

/** Takes back a person added by mistake, who has never signed in. */
export const removeNewUser = command({
  name: "people.removeNewUser",
  screens: ["user-management"],
  input: z.strictObject({ personId: PersonId }),
  result: z.object({}),
  refusals: { ...RULES, HAS_SIGNED_IN: 422 },
});

/** Ends all the person's sessions. */
export const resetPassword = command({
  name: "people.resetPassword",
  screens: ["user-management"],
  input: z.strictObject({ personId: PersonId }),
  result: temporary,
  refusals: RULES,
});

export const unlockUsername = command({
  name: "people.unlockUsername",
  screens: ["user-management"],
  input: z.strictObject({ personId: PersonId }),
  result: z.object({}),
  refusals: { ...RULES, NOT_LOCKED: 422 },
});

/** The person's department follows the role. */
export const setRole = command({
  name: "people.setRole",
  screens: ["staff-directory"],
  input: z.strictObject({ personId: PersonId, role: RoleCode }),
  result: z.object({}),
  refusals: { ...RULES, DEPARTMENT_OFF: 422 },
});

export const setLevel = command({
  name: "people.setLevel",
  screens: ["staff-directory", "department-levels"],
  input: z.strictObject({ personId: PersonId, level: z.enum(LEVELS) }),
  result: z.object({}),
  refusals: RULES,
});

/** Closes one screen for one person, or opens it again. It cannot open a screen their role does not. */
export const blockScreen = command({
  name: "people.blockScreen",
  screens: ["staff-directory", "department-levels"],
  input: z.strictObject({ personId: PersonId, screen: Screen, isBlocked: z.boolean() }),
  result: z.object({}),
  refusals: RULES,
});

/** The person no longer works here. Closes their sign-in at once, also when the last day is still to come. */
export const markLeft = command({
  name: "people.markLeft",
  screens: ["staff-directory"],
  input: z.strictObject({
    personId: PersonId,
    lastDay: z.iso.date("Enter the last day as YYYY-MM-DD."),
    reason: z.string().trim().min(1, "Give a reason for leaving.").max(500),
  }),
  result: z.object({}),
  refusals: { ...RULES, TOO_FAR_AHEAD: 422 },
});
