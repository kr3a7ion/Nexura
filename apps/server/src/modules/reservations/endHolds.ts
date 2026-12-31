import type { JobHandler } from "../../jobs/worker.ts";
import { releaseGroupRooms } from "../../kernel/heldRooms.ts";
import { workingDay } from "../../kernel/businessDate.ts";
import { addNights } from "../../kernel/nights.ts";
import { changeGroup, findGroup } from "./groups.ts";
import { endOffer, readEntries, removeEntry, type Changing, type Entry } from "./waitlist.ts";

const MINUTE_MS = 60_000;
/** How long a room is kept for a guest nobody has told. */
const UNTOLD_MS = 24 * 60 * MINUTE_MS;
/** So the desk can still ask for new dates. */
const KEEP_DAYS = 7;

/** Does what the clock asks for, once, however long the server was off. */
export function endWhatIsOver(context: Changing): void {
  const { db, now, today } = context;
  const over = db.prepare("SELECT DISTINCT group_id FROM group_rooms JOIN groups g ON g.id = group_id WHERE released_at IS NULL AND g.cutoff < ?")
    .pluck().all(today) as string[];
  for (const id of over) changeGroup(context, findGroup(db, id)!, () => releaseGroupRooms(db, id, now));

  const hasRunOut = ({ offer }: Entry) => offer && offer.answerBy !== null && offer.answerBy <= now;
  for (const entry of readEntries(db).filter(hasRunOut)) endOffer(context, entry, "ran out");
  // The guest never heard of it, so they keep their turn. The room goes on sale, and not to someone else nobody tells.
  const isForgotten = ({ offer, arrival }: Entry) => offer && offer.answerBy === null && (arrival < today || offer.madeAt + UNTOLD_MS <= now);
  for (const entry of readEntries(db).filter(isForgotten)) endOffer(context, entry, "withdrawn");
  for (const entry of readEntries(db).filter(({ departure }) => addNights(departure, KEEP_DAYS) < today)) removeEntry(context, entry);
}

export const endHolds: JobHandler = {
  everyMs: MINUTE_MS,
  async run(_data, { db, now, save }) {
    save((changed) => endWhatIsOver({ db, now, today: workingDay(db, now), changed }));
  },
};
