import type { Db } from "./db.ts";

/**
 * Runs `fn` so that all its writes are kept, or none.
 *
 * The write lock is taken first (BEGIN IMMEDIATE). Without that, two callers can both
 * read "one room left" before either writes. Read what you decide on inside `fn`:
 * a read from before the lock may be out of date.
 *
 * Inside another transaction this is a savepoint: a failure undoes only its own writes.
 */
export function immediateTransaction<T>(db: Db, fn: () => T): T {
  return db.transaction(fn).immediate();
}
