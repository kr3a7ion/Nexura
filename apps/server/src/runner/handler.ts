import type { Command, Refusals } from "@hms/contract/command";
import type { z } from "zod";
import type { AppError, Extra } from "../kernel/appError.ts";
import type { Db } from "../kernel/db.ts";
import type { Identity } from "./access.ts";
import type { Change } from "./changes.ts";

export interface Context<R extends Refusals = Refusals> {
  db: Db;
  now: number;
  person: Identity;
  /** Reports a record the command changed. The runner writes the audit line, live event and outbox row. */
  changed(change: Change): void;
  /** Queues work that may be slow or need the network. It runs after the commit. */
  addJob(kind: string, data: object): void;
  /** Makes one of the refusals the command declared. Throw it: everything is undone. */
  refuse(code: keyof R & string, message: string, extra?: Extra): AppError;
}

/** A command and the code that carries it out, inside one transaction. It must not wait for anything. */
export interface Handler {
  command: Command;
  run(input: unknown, context: Context): object;
}

export function handle<Input extends z.ZodType, Result extends z.ZodType, R extends Refusals>(
  command: Command<Input, Result, R>,
  run: (input: z.output<Input>, context: Context<R>) => z.output<Result> & object,
): Handler {
  // The runner gives each handler input checked by its own command, so the types hold.
  return { command, run: run as Handler["run"] };
}
