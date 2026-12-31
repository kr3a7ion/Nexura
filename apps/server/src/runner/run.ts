import { reveal } from "@hms/contract/secret";
import type { Command } from "@hms/contract/command";
import { addJob } from "../jobs/queue.ts";
import type { JobHandlers } from "../jobs/worker.ts";
import { AppError } from "../kernel/appError.ts";
import type { Db } from "../kernel/db.ts";
import { immediateTransaction } from "../kernel/tx.ts";
import { mayOpen, type Identity } from "./access.ts";
import { saveChanges, type Change } from "./changes.ts";
import type { Epoch } from "./epoch.ts";
import type { Context, Handler } from "./handler.ts";
import { findAnswer, hashRequest, saveAnswer, type Answer } from "./idempotency.ts";
import { refusal } from "./refusal.ts";

export interface Call {
  person: Identity | null;
  input: unknown;
  key: string;
  epoch: string;
  requestId: string;
}

export interface RunnerOptions {
  db: Db;
  epoch: Epoch;
  jobs: JobHandlers;
  /** Wakes the live stream and the job worker. */
  afterCommit: () => void;
}

/** Pairs each declared command with its handler, and fails when one has none. */
export function matchHandlers(declared: readonly Command[], handlers: readonly Handler[]): Handler[] {
  return declared.map((command) => {
    const handler = handlers.find((each) => each.command === command);
    if (!handler) throw new Error(`The command ${command.name} has no handler.`);
    return handler;
  });
}

function checkInput({ input }: Command, value: unknown): unknown {
  const checked = input.safeParse(value);
  if (checked.success) return checked.data;
  const { path, message } = checked.error.issues[0]!;
  throw refusal("INVALID_INPUT", message, path.length > 0 ? { field: path.join(".") } : {});
}

/** Carries out one command completely, or not at all (section 4.2). Returns the answer to send. */
export function runCommand({ db, epoch, jobs, afterCommit }: RunnerOptions, { command, run }: Handler, call: Call): unknown {
  const { person, key, requestId } = call;
  if (!person) throw refusal("NOT_SIGNED_IN", "Sign in first.");
  if (!mayOpen(person, command.screens)) throw refusal("NOT_ALLOWED", "Your account can't do this.");
  if (!/^[\w-]{8,64}$/.test(key) || !call.epoch) {
    throw refusal("INVALID_REQUEST", "This request has no usable key, or does not name the epoch.");
  }
  const input = checkInput(command, call.input);
  const requestHash = hashRequest(command.name, person.personId, input);

  function runOnce(signedIn: Identity): object {
    const now = Date.now();
    const changes: Change[] = [];
    const context: Context = {
      db,
      now,
      person: signedIn,
      changed: (change) => { changes.push(change); },
      addJob(kind, data) {
        if (!Object.hasOwn(jobs, kind)) throw new Error(`Nothing handles jobs of the kind ${kind}.`);
        addJob(db, kind, data, now);
      },
      refuse: (code, message, extra) => new AppError(command.refusals[code]!, code, message, extra),
    };
    const result = run(input, context);
    if (result instanceof Promise) throw new Error(`${command.name} must not wait: a job does slow work.`);
    const { personId, deviceId } = signedIn;
    saveChanges(db, { at: now, epoch: epoch.id, command: command.name, personId, deviceId, requestId }, changes);
    const hasSecret = JSON.stringify(result) !== JSON.stringify(reveal(result));
    saveAnswer(db, key, requestHash, { result, hasSecret }, now);
    return result;
  }

  const outcome = immediateTransaction(db, (): { first: object } | { again: Answer } => {
    if (call.epoch !== epoch.id) {
      throw refusal("SERVER_RESTORED", "The hotel's records were restored. Check what is there before you try again.");
    }
    const answer = findAnswer(db, key, requestHash);
    return answer ? { again: answer } : { first: runOnce(person) };
  });

  if ("again" in outcome) {
    const { result, hasSecret } = outcome.again;
    if (hasSecret) throw refusal("ALREADY_DONE", "Already done. Make a new code if you did not see it.");
    return result;
  }
  epoch.mark();
  afterCommit();
  return reveal(outcome.first);
}
