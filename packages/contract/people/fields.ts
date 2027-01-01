import { z } from "zod";
import { secret } from "../secret.ts";
import { ROLE_CODES, SCREENS } from "./departments.ts";

export const PersonId = z.string().min(1).max(64);
export const RoleCode = z.enum(ROLE_CODES, "Choose a role.");
export const Screen = z.string().refine((screen) => SCREENS.includes(screen), "There is no such screen.");
export const PersonName = z.string().trim().min(1, "Enter a name and username.").max(80, "Use 80 letters or fewer.");

/** Case and spaces around a username do not matter. */
export const NewUsername = z.string().trim().toLowerCase().min(1, "Enter a name and username.").max(40, "Use 40 letters or fewer.")
  .regex(/^[a-z0-9]+([._-][a-z0-9]+)*$/, "Use only letters, numbers and dots in a username, for example tola.bello.");

/** What someone typed to sign in. Any text, so that a strange one gets the same answer as a wrong one. */
export const TypedUsername = z.string().trim().toLowerCase().max(200);
export const TypedPassword = secret(z.string().max(200));

export const NewPassword = secret(z.string().min(8, "Use at least 8 characters.").max(200, "Use 200 characters or fewer.")
  .regex(/\d/, "Include at least one number."));

/** What a command that checks a password or code may answer. */
export const CHECKED = {
  /** The same for an unknown username. "details" has triesLeft. */
  WRONG_PASSWORD: 422,
  /** Five wrong tries on this device. "details" has until, in milliseconds since 1970. */
  LOCKED: 429,
} as const;
