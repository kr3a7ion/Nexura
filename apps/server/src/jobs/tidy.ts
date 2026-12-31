import type { JobHandler } from "./worker.ts";

const HOUR_MS = 60 * 60_000;

/** Removes what is kept only for a while. */
export const tidy: JobHandler = {
  everyMs: HOUR_MS,
  async run(_data, { db, now }) {
    db.prepare("DELETE FROM events WHERE at < ?").run(now - 48 * HOUR_MS);
    db.prepare("DELETE FROM idempotency_keys WHERE at < ?").run(now - 7 * 24 * HOUR_MS);
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
    db.prepare("DELETE FROM sign_in_failures WHERE last_at < ?").run(now - 24 * HOUR_MS);
  },
};
