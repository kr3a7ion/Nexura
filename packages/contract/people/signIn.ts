import { z } from "zod";
import { command } from "../command.ts";
import { secret } from "../secret.ts";
import { NewPassword, TypedPassword, TypedUsername } from "./fields.ts";

/** What a command that checks a password or code may answer. */
const CHECKED = {
  /** The same for an unknown username. "details" has triesLeft. */
  WRONG_PASSWORD: 422,
  /** Five wrong tries on this device. "details" has until, in milliseconds since 1970. */
  LOCKED: 429,
  /** Too many people sign in at this moment. Nothing was counted. */
  BUSY: 429,
} as const;

/** The server's answer sets the session cookie. Use a new key for every send, also after a lost answer. */
export const signIn = command({
  name: "people.signIn",
  screens: "public",
  input: z.strictObject({ username: TypedUsername, password: TypedPassword }),
  result: z.object({ /** The password is temporary: only changePassword and signOut work. */ mustChange: z.boolean() }),
  refusals: { ...CHECKED, ACCOUNT_CLOSED: 403 },
});

export const signOut = command({
  name: "people.signOut",
  screens: "self",
  input: z.strictObject({}),
  result: z.object({}),
  refusals: {},
});

/** Ends the person's other sessions. This one goes on. */
export const changePassword = command({
  name: "people.changePassword",
  screens: "self",
  input: z.strictObject({ current: TypedPassword, next: NewPassword }),
  result: z.object({}),
  refusals: { ...CHECKED, SAME_PASSWORD: 422, WEAK_PASSWORD: 422 },
});

/** The owner forgot their password. The code works once, and the answer has the next one. */
export const useResetCode = command({
  name: "people.useResetCode",
  screens: "public",
  input: z.strictObject({ username: TypedUsername, code: TypedPassword, password: NewPassword }),
  result: z.object({ newCode: secret(z.string()) }),
  refusals: { ...CHECKED, WEAK_PASSWORD: 422 },
});

/** The owner lost the paper with the reset code, or never saw it. The old code stops working. */
export const makeResetCode = command({
  name: "people.makeResetCode",
  screens: "self",
  input: z.strictObject({ password: TypedPassword }),
  result: z.object({ newCode: secret(z.string()) }),
  refusals: { ...CHECKED, NOT_OWNER: 422 },
});
