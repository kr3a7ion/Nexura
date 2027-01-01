import type { z } from "zod";

/** Names one press of a button. Sending the same key again gives the first answer, and does nothing new. */
export const KEY_HEADER = "idempotency-key";
/** The server's epoch, as the live stream last gave it. A restored server has a new one. */
export const EPOCH_HEADER = "x-hms-epoch";

/** Who may do or hear something: whoever can open one of these screens, or everyone who is signed in. */
export type Audience = readonly string[] | "everyone";

/**
 * Who may give a command. Besides an audience:
 * - "self": anyone signed in, also with a temporary password. For a person's own sign-in.
 * - "public": no sign-in is needed. Only for signing in, first-run setup and pairing a tablet.
 * - "tablet": a tablet that is paired with a desk. No person, whatever their role.
 * - "server computer": no sign-in is needed, but only a browser on the server computer itself may. Only for a restore.
 */
export type Callers = Audience | "self" | "public" | "tablet" | "server computer";

/** Codes a command may refuse with, and the HTTP status of each. */
export type Refusals = Readonly<Record<string, 400 | 401 | 403 | 404 | 409 | 422 | 429>>;

/** One thing a person does. The server, the screens and the API document are all made from this. */
export interface Command<Input extends z.ZodType = z.ZodType, Result extends z.ZodType = z.ZodType, R extends Refusals = Refusals> {
  /** <department>.<action>. It never changes: a different command gets a different name. */
  name: string;
  screens: Callers;
  /** What it does depends on which day it is, so it waits while the server can't know that (CLOCK_IN_DOUBT). */
  needsToday?: true;
  input: Input;
  result: Result;
  refusals: R;
}

export const command = <Input extends z.ZodObject, Result extends z.ZodObject, const R extends Refusals>(
  declared: Command<Input, Result, R>,
): Command<Input, Result, R> => declared;

/** What any command may answer, besides its own refusals. */
export const COMMON_REFUSALS = {
  INVALID_REQUEST: 400,
  INVALID_INPUT: 400,
  NOT_SIGNED_IN: 401,
  NOT_ALLOWED: 403,
  /** This is done at the server computer itself. */
  ONLY_AT_SERVER: 403,
  /** For a tablet: nobody paired it, or somebody ended that. Show the page for the code. */
  NOT_PAIRED: 401,
  /** Signed in with a temporary password: choose your own first. */
  MUST_CHANGE_PASSWORD: 403,
  /** The request comes from a page the server did not send. */
  WRONG_ORIGIN: 403,
  /** From another computer, only HTTPS will do: anyone on the network could read the password. */
  HTTPS_REQUIRED: 403,
  /** Too many passwords are being checked or made at this moment. Nothing was done: try again. */
  BUSY: 429,
  /** This key was used for something else. */
  KEY_REUSED: 409,
  /** It ran before, and its answer held a secret that was not kept. */
  ALREADY_DONE: 409,
  /** The server went back to an older copy. Check what is there before trying again. */
  SERVER_RESTORED: 409,
  /** The server started with a clock that may be wrong. Someone confirms the time first (it.confirmClock). */
  CLOCK_IN_DOUBT: 409,
} as const satisfies Refusals;
