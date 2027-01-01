import { ANSWER_MINUTES } from "@hms/contract/housekeeping/doNotDisturb";
import type { JobHandler } from "../../jobs/worker.ts";
import { allUndisturbed, checkDueAt, markTold, turnOff } from "./doNotDisturb.ts";
import { changeEntry, end, openEntries, stateOf } from "./entries.ts";

/** What time alone does to Do not disturb: it ends, a check falls due, a request waits too long, and an approval runs out. */
export const watchGuests: JobHandler = {
  everyMs: 30_000,
  async run(_data, { db, now, save }) {
    save((changed) => {
      const context = { db, now, changed };
      for (const bookingId of db.prepare("SELECT booking_id FROM do_not_disturb WHERE ended_at IS NULL AND until <= ?").pluck().all(now) as string[]) turnOff(context, bookingId, "off", null);
      for (const each of allUndisturbed(db, now)) {
        const dueAt = checkDueAt(each, now);
        // Once for each time that it falls due.
        if (dueAt !== null && (each.toldAt ?? 0) < dueAt) markTold(context, each);
      }
      for (const entry of openEntries(db)) {
        if (stateOf(entry, now) === "ended") end(context, entry, "unused");
        else if (entry.answer === "waiting" && entry.toldAgainAt === null && entry.askedAt + ANSWER_MINUTES * 60_000 <= now) changeEntry(context, entry, { toldAgainAt: now });
      }
    });
  },
};
