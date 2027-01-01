// How clean each room is, and who worked on it.
import type { CLEANING_STATES } from "@hms/contract/housekeeping/cleaning";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export type CleaningState = (typeof CLEANING_STATES)[number];
type Writing = Pick<Context, "db" | "now" | "person" | "changed">;

export interface Cleaning {
  state: CleaningState;
  version: number;
  /** Null: nobody has used the room yet, and it counts as inspected. */
  changedAt: number | null;
  note: string;
  cleanerId: string | null;
  /** Everyone who was given it or worked on it since it was dirty. */
  workers: string[];
  cleanedBy: string | null;
}

const UNUSED: Cleaning = { state: "inspected", version: 0, changedAt: null, note: "", cleanerId: null, workers: [], cleanedBy: null };

export function findCleaning(db: Db, roomId: string): Cleaning {
  const row = db.prepare(`
    SELECT state, version, changed_at AS changedAt, note, cleaner_id AS cleanerId, workers, cleaned_by AS cleanedBy FROM room_cleaning WHERE room_id = ?`)
    .get(roomId) as (Omit<Cleaning, "workers"> & { workers: string }) | undefined;
  return row ? { ...row, workers: JSON.parse(row.workers) as string[] } : UNUSED;
}

export const cleaningOf = (db: Db, roomId: string): CleaningState => findCleaning(db, roomId).state;

/** Returns the new version. Whoever has the room or is named in `workers` stays on its list until it is dirty again. */
export function saveCleaning({ db, now, person, changed }: Writing, roomId: string, change: Partial<Omit<Cleaning, "version" | "changedAt">>): number {
  const before = findCleaning(db, roomId);
  const after = { ...before, ...change, version: before.version + 1 };
  if (after.cleanerId !== null) after.workers = [...new Set([...after.workers, after.cleanerId])];
  db.prepare(`
    INSERT OR REPLACE INTO room_cleaning (room_id, state, version, changed_at, changed_by, note, cleaner_id, workers, cleaned_by)
    VALUES (@roomId, @state, @version, @now, @by, @note, @cleanerId, @workers, @cleanedBy)`).run({ ...after, workers: JSON.stringify(after.workers), roomId, now, by: person.personId });
  const shown = ({ state, cleanerId }: Cleaning) => ({ state, cleanerId });
  changed({ topic: "rooms", record: "roomCleaning", id: roomId, version: after.version, before: shown(before), after: shown(after), central: { state: after.state } });
  return after.version;
}

/** The work begins again, so what was done before is no longer anybody's. The cleaner keeps the room. */
export const makeDirty = (context: Writing, roomId: string, note = ""): number =>
  saveCleaning(context, roomId, { state: "dirty", note, workers: [], cleanedBy: null });

/** Nobody inspects a room that was given to them, also if it was taken back, or that they worked on. */
export const isOwnWork = ({ workers }: Cleaning, personId: string): boolean => workers.includes(personId);
