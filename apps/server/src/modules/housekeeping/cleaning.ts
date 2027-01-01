import type { CLEANING_STATES } from "@hms/contract/housekeeping/cleaning";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export type CleaningState = (typeof CLEANING_STATES)[number];

const find = (db: Db, roomId: string) =>
  (db.prepare("SELECT state, version FROM room_cleaning WHERE room_id = ?").get(roomId) ?? { state: "inspected", version: 0 }) as { state: CleaningState; version: number };

/** A room that nobody has used yet counts as inspected. */
export const cleaningOf = (db: Db, roomId: string): CleaningState => find(db, roomId).state;

export function setCleaning({ db, now, person, changed }: Pick<Context, "db" | "now" | "person" | "changed">, roomId: string, state: CleaningState): void {
  const before = find(db, roomId);
  if (before.state === state) return;
  const version = before.version + 1;
  db.prepare("INSERT OR REPLACE INTO room_cleaning (room_id, state, version, changed_at, changed_by) VALUES (?, ?, ?, ?, ?)")
    .run(roomId, state, version, now, person.personId);
  changed({ topic: "rooms", record: "roomCleaning", id: roomId, version, before: { state: before.state }, after: { state }, central: { state } });
}
