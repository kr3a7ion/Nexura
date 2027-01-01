import type { Command } from "@hms/contract/command";
import { reveal, type Secret } from "@hms/contract/secret";
import type { z } from "zod";
import { addJob } from "../jobs/queue.ts";
import type { JobHandlers } from "../jobs/worker.ts";
import { AppError } from "../kernel/appError.ts";
import { businessDate } from "../kernel/businessDate.ts";
import type { Clock } from "../kernel/clock.ts";
import type { Db } from "../kernel/db.ts";
import { immediateTransaction } from "../kernel/tx.ts";
import { admit, type Asker } from "./access.ts";
import { addAuditLine } from "./audit.ts";
import { saveChanges, type Change } from "./changes.ts";
import type { Epoch } from "./epoch.ts";
import type { Caller, Context, Handler } from "./handler.ts";
import { findAnswer, hashRequest, saveAnswer, type Answer } from "./idempotency.ts";
import { refusal } from "./refusal.ts";

/** Who sent it is asked again when time has passed, because access may have been taken away. */
export interface Call extends Asker {
  deviceId: string | null;
  input: unknown;
  key: string;
  epoch: string;
  requestId: string;
}

export interface Cookie {
  name: string;
  /** Null takes the cookie away. */
  value: Secret | null;
  keepMs: number | undefined;
}

export interface Outcome {
  answer: unknown;
  cookies: Cookie[];
}

export interface RunnerOptions {
  db: Db;
  clock: Clock;
  epoch: Epoch;
  jobs: JobHandlers;
  /** Wakes the live stream and the job worker. */
  afterCommit: () => void;
  /** Closes this database, and opens the restored one in its place. False when that could not be done, and this one is open again. */
  openRestored: () => Promise<boolean>;
}

/** Pairs each declared command with its handler, and fails when one has none. */
export function matchHandlers(declared: readonly Command[], handlers: readonly Handler[]): Handler[] {
  return declared.map((command) => {
    const handler = handlers.find((each) => each.command === command);
    if (!handler) throw new Error(`The command ${command.name} has no handler.`);
    return handler;
  });
}

export function checkInput(input: z.ZodType, value: unknown): unknown {
  const checked = input.safeParse(value);
  if (checked.success) return checked.data;
  const { path, message } = checked.error.issues[0]!;
  throw refusal("INVALID_INPUT", message, path.length > 0 ? { field: path.join(".") } : {});
}

function repeat({ result, hasSecret }: Answer): Outcome {
  if (hasSecret) throw refusal("ALREADY_DONE", "Already done. Make a new code if you did not see it.");
  return { answer: result, cookies: [] };
}

/** Carries out one command completely, or not at all (section 4.2). */
export async function runCommand(options: RunnerOptions, handler: Handler, call: Call): Promise<Outcome> {
  const { db, clock, epoch, jobs, afterCommit, openRestored } = options;
  const { command, prepare, run } = handler;
  const { key, requestId } = call;

  let { person, tablet } = admit(call, command.screens);
  const deviceId = tablet?.tabletId ?? call.deviceId;
  if (!/^[\w-]{8,64}$/.test(key) || !call.epoch) {
    throw refusal("INVALID_REQUEST", "This request has no usable key, or does not name the epoch.");
  }
  const input = checkInput(command.input, call.input);
  if (call.epoch !== epoch.id) {
    throw refusal("SERVER_RESTORED", "The hotel's records were restored. Check what is there before you try again.");
  }
  const requestHash = hashRequest(command.name, person?.personId ?? tablet?.tabletId ?? null, input);
  const origin = () => ({
    at: clock.now(), businessDate: businessDate(db), epoch: epoch.id, command: command.name, personId: person?.personId ?? null, deviceId, requestId,
  });
  const caller = (now: number): Caller => ({
    db,
    now,
    clock,
    sessionId: (person ?? call.identify())?.sessionId ?? null,
    deviceId,
    // A handler that looks for somebody its command does not ask for finds null, and fails.
    person: person!,
    tablet: tablet!,
    refuse: (code, message, extra) => new AppError(command.refusals[code]!, code, message, extra),
  });

  function note(record: string, recordId: string, after: object): void {
    const line = { ...origin(), record, recordId, before: null, after: JSON.stringify(after) };
    immediateTransaction(db, () => addAuditLine(db, line));
    epoch.mark();
  }

  let prepared: unknown;
  if (prepare) {
    // First, because a password that was changed the first time would now be a wrong one.
    const answer = findAnswer(db, key, requestHash);
    if (answer) return repeat(answer);
    prepared = await prepare(input, Object.assign(caller(clock.now()), { note }));
    ({ person, tablet } = admit(call, command.screens));
  }

  let ifNotRestored: AppError | undefined;
  function runOnce(): { result: object; cookies: Cookie[] } {
    if (command.needsToday && !clock.read().isDaySure) {
      throw refusal("CLOCK_IN_DOUBT", "The server was off, and can't tell which day it is. Look at the time on the server computer. If it is wrong, set the computer's clock first. If it is right, confirm it.");
    }
    const from = origin();
    const changes: Change[] = [];
    const cookies: Cookie[] = [];
    const context: Context = Object.assign(caller(from.at), {
      changed(change: Change) { changes.push(change); },
      addJob(kind: string, data: object) {
        if (!Object.hasOwn(jobs, kind)) throw new Error(`Nothing handles jobs of the kind ${kind}.`);
        addJob(db, kind, data, from.at);
      },
      openRestored(ifNot: AppError) { ifNotRestored = ifNot; },
      actAs(personId: string) { from.personId = personId; },
      setCookie(name: string, value: Secret | null, keepMs?: number) { cookies.push({ name, value, keepMs }); },
    });

    const result = run(input, context, prepared);
    if (result instanceof Promise) throw new Error(`${command.name} must not wait: a job does slow work.`);
    saveChanges(db, from, changes);
    const hasSecret = cookies.some(({ value }) => value) || JSON.stringify(result) !== JSON.stringify(reveal(result));
    // If it then fails, a repeat must not hear that the hotel was restored.
    if (!ifNotRestored) saveAnswer(db, key, requestHash, { result, hasSecret }, from.at);
    return { result, cookies };
  }

  const outcome = immediateTransaction(db, () => {
    const answer = findAnswer(db, key, requestHash);
    return answer ? { again: answer } : runOnce();
  });
  if ("again" in outcome) return repeat(outcome.again);
  epoch.mark();
  if (!ifNotRestored) afterCommit();
  else if (!(await openRestored())) throw ifNotRestored;
  return { answer: reveal(outcome.result), cookies: outcome.cookies };
}
