import type { Logger } from "pino";
import type { Db } from "../kernel/db.ts";
import type { Change } from "../runner/changes.ts";
import { addJob } from "./queue.ts";

const LOOK_EVERY_MS = 1000;
const FIRST_WAIT_MS = 5000;
const LONGEST_WAIT_MS = 15 * 60_000;

/** Runs `work` in one transaction, and saves what it changed for the audit log, the screens and central. */
export type SaveWork = (kind: string, now: number, work: (changed: (change: Change) => void) => void) => void;

export interface JobContext {
  db: Db;
  now: number;
  save(work: (changed: (change: Change) => void) => void): void;
}

export interface JobHandler {
  /**
   * Does the work. If it throws, it runs again later. It can also run again after it
   * finished, if the power went just then, so doing it twice must do no harm.
   */
  run(data: unknown, context: JobContext): Promise<void>;
  /** For a job that repeats: how long after each success. One queued besides it runs once. */
  everyMs?: number;
}

export type JobHandlers = Readonly<Record<string, JobHandler>>;

interface Job {
  id: number;
  data: string;
  failures: number;
}

export interface Worker {
  /** Runs what is due now. Resolves when there is nothing left to do. */
  wake(): Promise<void>;
  /** Waits a while for running jobs. One that is cut off runs again after the next start. */
  stop(waitMs?: number): Promise<void>;
}

/** Runs queued jobs: those of one kind in turn, different kinds side by side. */
export function startWorker(options: { db: Db; log: Logger; jobs: JobHandlers; save: SaveWork; now: () => number }): Worker {
  const { db, log, jobs, save, now } = options;
  const nextDue = db.prepare("SELECT id, data, failures FROM jobs WHERE kind = ? AND run_at <= ? ORDER BY run_at, id LIMIT 1");
  const another = db.prepare("SELECT 1 FROM jobs WHERE kind = ? AND id <> ?");
  const running = new Map<string, Promise<void>>();
  let stopping = false;

  for (const [kind, { everyMs }] of Object.entries(jobs)) {
    const queued = db.prepare("SELECT 1 FROM jobs WHERE kind = ?").get(kind);
    if (everyMs && !queued) addJob(db, kind, {}, now());
  }

  async function runKind(kind: string, { run, everyMs }: JobHandler): Promise<void> {
    while (!stopping) {
      const job = nextDue.get(kind, now()) as Job | undefined;
      if (!job) return;
      let failure: { err: unknown } | undefined;
      try {
        const at = now();
        await run(JSON.parse(job.data), { db, now: at, save: (work) => save(kind, at, work) });
      } catch (err) {
        failure = { err };
      }
      // The server stopped without waiting for this job. It is still in the table.
      if (!db.open) return;

      if (failure) {
        const failures = job.failures + 1;
        const wait = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** (failures - 1));
        db.prepare("UPDATE jobs SET failures = ?, run_at = ? WHERE id = ?").run(failures, now() + wait, job.id);
        log.warn({ err: failure.err, job: kind, failures }, "a job failed and will run again");
      } else if (everyMs && !another.get(kind, job.id)) {
        db.prepare("UPDATE jobs SET failures = 0, data = '{}', run_at = ? WHERE id = ?").run(now() + everyMs, job.id);
      } else {
        db.prepare("DELETE FROM jobs WHERE id = ?").run(job.id);
      }
    }
  }

  async function wake(): Promise<void> {
    for (const [kind, handler] of Object.entries(jobs)) {
      if (running.has(kind)) continue;
      const work = runKind(kind, handler)
        // Such as a full disk. The job is still queued, and the next look tries again.
        .catch((err: unknown) => log.error({ err, job: kind }, "could not work through the jobs"))
        .finally(() => running.delete(kind));
      running.set(kind, work);
    }
    await Promise.all(running.values());
  }

  const timer = setInterval(wake, LOOK_EVERY_MS);
  return {
    wake,
    async stop(waitMs = 5000) {
      stopping = true;
      clearInterval(timer);
      const giveUp = Promise.withResolvers<void>();
      const patience = setTimeout(giveUp.resolve, waitMs);
      await Promise.race([Promise.all(running.values()), giveUp.promise]);
      clearTimeout(patience);
    },
  };
}
