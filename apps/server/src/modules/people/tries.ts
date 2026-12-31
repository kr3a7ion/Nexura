// Counts wrong passwords (section 9.1). Five on one device lock the username there for 15
// minutes, so nobody can lock out a colleague at another desk.
import crypto from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { Secret } from "@hms/contract/secret";
import { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Preparation } from "../../runner/handler.ts";
import { refusal } from "../../runner/refusal.ts";
import type { Passwords } from "./passwords.ts";

const TRIES = 5;
const LOCK_MS = 15 * 60_000;
const SLOWEST_MS = 10_000;

/** Tests count the waiting instead of doing it. No setting can. */
export type Wait = (ms: number) => Promise<unknown>;
export const reallyWait: Wait = (ms) => setTimeout(ms);

// New at each start, so nobody can work out later what was typed.
const hiding = crypto.randomBytes(32);
const hidden = (username: string) => crypto.createHmac("sha256", hiding).update(username).digest("hex");

interface Failures {
  fails: number;
  locked_until: number | null;
}

/**
 * Counts one try before the password is looked at, so that many at once cannot slip through.
 * Returns how long to wait first: a second for each recent failure above five on all devices together.
 */
function countTry(db: Db, subject: string, device: string, now: number, locked: (until: number) => AppError) {
  const row = db.prepare("SELECT fails, locked_until FROM sign_in_failures WHERE subject = ? AND device_id = ?")
    .get(subject, device) as Failures | undefined;
  if (row?.locked_until && row.locked_until > now) throw locked(row.locked_until);

  // After a lock has ended, the count begins again.
  const fails = row && !row.locked_until ? row.fails + 1 : 1;
  const until = fails >= TRIES ? now + LOCK_MS : null;
  db.prepare("INSERT OR REPLACE INTO sign_in_failures (subject, device_id, fails, locked_until, last_at) VALUES (?, ?, ?, ?, ?)")
    .run(subject, device, fails, until, now);
  const everywhere = db.prepare("SELECT sum(fails) FROM sign_in_failures WHERE subject = ? AND last_at > ?")
    .pluck().get(subject, now - LOCK_MS) as number;
  return { triesLeft: TRIES - fails, waitMs: Math.min(Math.max(everywhere - TRIES, 0) * 1000, SLOWEST_MS) };
}

/** Takes back a try whose password was never looked at. */
function forgetTry(db: Db, subject: string, device: string): void {
  db.prepare("UPDATE sign_in_failures SET fails = fails - 1, locked_until = NULL WHERE subject = ? AND device_id = ?").run(subject, device);
}

export function clearTries(db: Db, subject: string, device?: string): number {
  const everywhere = device === undefined;
  return db.prepare(`DELETE FROM sign_in_failures WHERE subject = ? ${everywhere ? "" : "AND device_id = ?"}`)
    .run(...(everywhere ? [subject] : [subject, device])).changes;
}

export interface Claim {
  username: string;
  /** Null when nobody has this username. */
  personId: string | null;
  /** What the secret must match. Null when there is nothing it could match. */
  hashed: string | null;
  secret: Secret;
  /** What to say when it does not. */
  wrong: string;
}

export type Prove = (
  caller: Pick<Preparation<{ WRONG_PASSWORD: 422; LOCKED: 429 }>, "db" | "now" | "deviceId" | "refuse" | "note">,
  claim: Claim,
) => Promise<void>;

/** Checks a password or code, and refuses a wrong one. Someone unknown gets the same answer, as slowly. */
export function createProve(passwords: Passwords, wait: Wait): Prove {
  return async ({ db, now, deviceId, refuse, note }, { username, personId, hashed, secret, wrong }) => {
    if (passwords.isBusy()) throw refusal("BUSY", "Many people are signing in. Try again in a moment.");
    const subject = personId ?? hidden(username);
    const device = deviceId ?? "";
    const { triesLeft, waitMs } = countTry(db, subject, device, now, (until) =>
      refuse("LOCKED", "This username is locked for 15 minutes.", { details: { until } }));

    await wait(waitMs);
    const isRight = await passwords.matches(hashed, secret).catch((err: unknown) => {
      // Others filled the places while this one waited.
      if (err instanceof AppError && err.code === "BUSY") forgetTry(db, subject, device);
      throw err;
    });
    if (!isRight) {
      if (triesLeft === 0 && personId) note("person", personId, { lockedOn: deviceId ?? "any other browser" });
      throw refuse("WRONG_PASSWORD", wrong, { details: { triesLeft } });
    }
    clearTries(db, subject, device);
  };
}
