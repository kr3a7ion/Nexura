import type { JobHandler } from "../../jobs/worker.ts";
import { allOpen, isMissed } from "./requests.ts";

/**
 * Tells the screens when a wake-up call is due, and again when it is missed. It never closes one: a call that came while
 * the server was off is told at the start, and the list of calls keeps it until someone deals with it.
 */
export const watchWakeUps: JobHandler = {
  everyMs: 10_000,
  async run(_data, { db, now, save }) {
    save((changed) => {
      const tell = (id: string, column: "told_at" | "missed_at") => {
        db.prepare(`UPDATE guest_requests SET ${column} = ? WHERE id = ?`).run(now, id);
        changed({ topic: "guestRequests", record: "wakeUp", id, version: now, before: null, after: { isMissed: column === "missed_at" } });
      };
      for (const request of allOpen(db)) {
        if (request.kind !== "wake-up" || request.dueAt > now) continue;
        if (request.toldAt === null) tell(request.id, "told_at");
        if (request.missedAt === null && isMissed(request, now)) tell(request.id, "missed_at");
      }
    });
  },
};
