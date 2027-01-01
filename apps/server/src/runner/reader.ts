import type { Read } from "@hms/contract/read";
import type { z } from "zod";
import type { Clock } from "../kernel/clock.ts";
import type { Db } from "../kernel/db.ts";
import type { Identity, TabletIdentity } from "./access.ts";

export interface ReadContext {
  db: Db;
  now: number;
  clock: Clock;
  epoch: string;
  /** Reading it in a public read is a fault, because nobody has signed in. */
  readonly person: Identity;
  /** Only in a read for tablets. */
  readonly tablet: TabletIdentity;
}

/** A read and the code that answers it. */
export interface Reader {
  read: Read;
  run(query: unknown, context: ReadContext): object;
}

export function answer<Query extends z.ZodType, Result extends z.ZodType>(
  read: Read<Query, Result>,
  run: (query: z.output<Query>, context: ReadContext) => z.output<Result> & object,
): Reader {
  return { read, run: run as Reader["run"] };
}

/** Pairs each declared read with its code, and fails when one has none. */
export function matchReaders(declared: readonly Read[], readers: readonly Reader[]): Reader[] {
  return declared.map((read) => {
    const reader = readers.find((each) => each.read === read);
    if (!reader) throw new Error(`Nothing answers ${read.name}.`);
    return reader;
  });
}
