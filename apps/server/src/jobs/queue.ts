import type { Db } from "../kernel/db.ts";

/** Queues work for the worker. Inside a transaction, it is queued only if that is saved. */
export function addJob(db: Db, kind: string, data: object, runAt: number): void {
  db.prepare("INSERT INTO jobs (kind, data, run_at) VALUES (?, ?, ?)").run(kind, JSON.stringify(data), runAt);
}
