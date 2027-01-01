// What time it is (section 4.4). The clock of the computer can be wrong, and a wrong one would release rooms, end
// offers and close rooms for years. So the server also counts for itself how much time has passed.
import type { Db } from "./db.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Computers put their clocks right by a little now and then. */
const BEHIND_MS = 10 * MINUTE_MS;
/** A night without power, or a computer that slept. */
const AHEAD_MS = DAY_MS;
/**
 * Nothing counts time exactly: a computer may drift a few seconds a day from the right time, and is put right again and
 * again. This allows ten times as much, so months of it are no doubt.
 */
const DRIFT = 1 / 1000;

export interface ClockState {
  /** The time the server works with. While the clock is in doubt it may be too early, and never too late. */
  now: number;
  pcTime: number;
  isSure: boolean;
  /** False when the clock was in doubt from the start: nobody knows how long the server was off. */
  isDaySure: boolean;
}

/** The clock was moved by more than a little, and believed. */
export interface Jump {
  from: number;
  to: number;
}

export interface Clock {
  read(): ClockState;
  now(): number;
  /** The jumps since the last call. */
  takeJumps(): Jump[];
  /** Someone says that the computer's time is right. Inside the command's transaction. */
  confirm(): void;
}

interface Readings {
  pcTime(): number;
  /** Counts the time this program runs. Nobody can set it. */
  running(): number;
}

const COMPUTER: Readings = { pcTime: () => Date.now(), running: () => performance.now() };

/** A time of the computer, and how long the program had run then. */
interface Mark {
  at: number;
  running: number;
}

/** Goes on from the last time the server knew. In a new hotel the computer is believed. */
export function openClock(db: Db, { pcTime, running }: Readings = COMPUTER): Clock {
  const mark = (at: number): Mark => ({ at, running: running() });
  const since = ({ at, running: then }: Mark) => Math.round(at + running() - then);

  let last = mark((db.prepare("SELECT known_at FROM server_clock").pluck().get() as number | null) ?? pcTime());
  /** The first sure time, or the last that someone confirmed. However often the clock is moved, all of it together is measured from here. */
  let first: Mark | null = null;
  /** What the jumps are measured from. */
  let noted = last;
  let jumps: Jump[] = [];

  function isBelieved(pc: number): boolean {
    if (pc < since(last) - BEHIND_MS) return false;
    const from = first ?? last;
    const driftMs = (running() - from.running) * DRIFT;
    return pc >= since(from) - BEHIND_MS - driftMs && pc <= since(from) + AHEAD_MS + driftMs;
  }

  function trust(pc: number): void {
    const expected = since(noted);
    if (Math.abs(pc - expected) > BEHIND_MS + (running() - noted.running) * DRIFT) {
      jumps.push({ from: expected, to: pc });
      noted = mark(pc);
    }
    last = mark(pc);
    first ??= last;
  }

  function read(): ClockState {
    const pc = pcTime();
    const isSure = isBelieved(pc);
    if (isSure) trust(pc);
    return { now: isSure ? pc : since(last), pcTime: pc, isSure, isDaySure: first !== null };
  }

  return {
    read,
    now: () => read().now,
    takeJumps() {
      const taken = jumps;
      jumps = [];
      return taken;
    },
    confirm() {
      const pc = pcTime();
      first = last = noted = mark(pc);
      db.prepare("UPDATE server_clock SET known_at = ?, doubted_at = NULL, is_confirmed = 1").run(pc);
      // A clock that was wrong before may have put them off for years.
      db.prepare("UPDATE jobs SET run_at = ? WHERE run_at > ?").run(pc, pc);
    },
  };
}

/** Keeps the time for the next start. Returns true when the clock came into doubt, or out of it, since the last look. */
export function keepClock(db: Db, { now, isSure, isDaySure }: ClockState): boolean {
  const wasSure = db.prepare("SELECT doubted_at IS NULL FROM server_clock").pluck().get() === 1;
  // What the server counted itself is right too, as long as it knew the time at first.
  if (isDaySure) db.prepare("UPDATE server_clock SET known_at = ?").run(now);
  if (isSure !== wasSure) db.prepare("UPDATE server_clock SET doubted_at = ?").run(isSure ? null : now);
  return isSure !== wasSure;
}

/** True after someone confirmed the time, until a manager closes a day by it. */
export const waitsForManager = (db: Db) => db.prepare("SELECT is_confirmed FROM server_clock").pluck().get() === 1;
export const managerClosedDay = (db: Db) => db.prepare("UPDATE server_clock SET is_confirmed = 0").run();
