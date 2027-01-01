import type { JobHandler } from "../../jobs/worker.ts";
import { endRequest } from "./desks.ts";
import { UNUSED_MS } from "./signatures.ts";

/** Takes back a card nobody signed in time. A day later nothing is left of it, nor of a signature that no check-in used. */
export const endSigning: JobHandler = {
  everyMs: 30_000,
  async run(_data, { db, now, save }) {
    save((changed) => {
      const late = db.prepare("SELECT id, desk_id AS deskId FROM sign_requests WHERE state IN ('sent', 'reading') AND until <= ?").all(now) as { id: string; deskId: string | null }[];
      for (const request of late) endRequest({ db, changed }, request, "ended");
      db.prepare("DELETE FROM sign_requests WHERE asked_at < ?").run(now - UNUSED_MS);
      db.prepare("DELETE FROM signatures WHERE booking_id IS NULL AND signed_at <= ?").run(now - UNUSED_MS);
    });
  },
};
