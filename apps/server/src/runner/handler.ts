import type { Command, Refusals } from "@hms/contract/command";
import type { Secret } from "@hms/contract/secret";
import type { z } from "zod";
import type { AppError, Extra } from "../kernel/appError.ts";
import type { Clock } from "../kernel/clock.ts";
import type { Db } from "../kernel/db.ts";
import type { Identity, TabletIdentity } from "./access.ts";
import type { Change } from "./changes.ts";

/** What a handler knows of the request. */
export interface Caller<R extends Refusals = Refusals> {
  db: Db;
  now: number;
  clock: Clock;
  /** Who asks. Reading it in a public command is a fault, because nobody has signed in. */
  readonly person: Identity;
  /** Which tablet asks. Only in a command for tablets. */
  readonly tablet: TabletIdentity;
  /** The session of the browser it comes from, also in a public command. */
  sessionId: string | null;
  /** The registered device it comes from. */
  deviceId: string | null;
  /** Makes one of the refusals the command declared. Throw it: everything is undone. */
  refuse(code: keyof R & string, message: string, extra?: Extra): AppError;
}

export interface Preparation<R extends Refusals = Refusals> extends Caller<R> {
  /** Writes an audit line at once. It stays, also when the command is then refused. */
  note(record: string, id: string, after: object): void;
}

export interface Context<R extends Refusals = Refusals> extends Caller<R> {
  /** Reports a record the command changed. The runner writes the audit line, live event and outbox row. */
  changed(change: Change): void;
  /** Queues work that may be slow or need the network. It runs after the commit. */
  addJob(kind: string, data: object): void;
  /** After the commit, the server closes this database and works with the restored one. `ifNot` is the answer when that fails. */
  openRestored(ifNot: AppError): void;
  /** Puts a person's name on what a public command did. */
  actAs(personId: string): void;
  /** Gives the browser a cookie that no script can read, or with null takes it away. */
  setCookie(name: string, value: Secret | null, keepMs?: number): void;
}

/** A command and the code that carries it out. */
export interface Handler {
  command: Command;
  /** Slow private work, such as hashing a password. It runs first and holds up nobody. */
  prepare?: (input: unknown, caller: Preparation) => Promise<unknown>;
  /** Runs inside one transaction. It must not wait for anything. Time has passed since prepare: look again. */
  run(input: unknown, context: Context, prepared: unknown): object;
}

// The runner gives each handler input checked by its own command, so the types below hold.

export function handle<Input extends z.ZodType, Result extends z.ZodType, R extends Refusals>(
  command: Command<Input, Result, R>,
  run: (input: z.output<Input>, context: Context<R>) => z.output<Result> & object,
): Handler {
  return { command, run: run as Handler["run"] };
}

/** For a command with slow private work. `run` gets what `prepare` made. */
export function handlePrepared<Input extends z.ZodType, Result extends z.ZodType, R extends Refusals, Prepared>(
  command: Command<Input, Result, R>,
  prepare: (input: z.output<Input>, caller: Preparation<R>) => Promise<Prepared>,
  run: (input: z.output<Input>, context: Context<R>, prepared: Prepared) => z.output<Result> & object,
): Handler {
  return { command, prepare: prepare as Handler["prepare"] & {}, run: run as Handler["run"] };
}
