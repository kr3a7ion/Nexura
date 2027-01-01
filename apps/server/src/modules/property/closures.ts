import crypto from "node:crypto";
import { NIGHTS_AHEAD } from "@hms/contract/property/fields";
import type { JobHandler } from "../../jobs/worker.ts";
import { workingDay } from "../../kernel/businessDate.ts";
import type { Db } from "../../kernel/db.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import { immediateTransaction } from "../../kernel/tx.ts";

export interface Closure {
  roomId: string;
  from: string;
  /** Null: until it is fixed. */
  until: string | null;
  reason: string;
}

const HOUR_MS = 60 * 60_000;

function closeNights(db: Db, closureId: string, roomId: string, nights: readonly string[]): void {
  const add = db.prepare("INSERT OR IGNORE INTO closed_nights (closure_id, night, room_id) VALUES (?, ?, ?)");
  for (const night of nights) add.run(closureId, night, roomId);
}

/** Closes the room until the closure's last night, or as far ahead as the hotel takes bookings. */
export function addClosure(db: Db, closure: Closure, by: { personId: string; now: number; today: string }): string {
  const { roomId, from, until, reason } = closure;
  const id = crypto.randomUUIDv7();
  db.prepare("INSERT INTO room_closures (id, room_id, from_night, until_night, reason, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, roomId, from, until, reason, by.now, by.personId);
  closeNights(db, id, roomId, nightsBetween(from, until ? addNights(until, 1) : addNights(by.today, NIGHTS_AHEAD)));
  return id;
}

/** Opens the nights that are still to come. The ones that have passed stay as a record. */
export const dropClosedNights = (db: Db, closureId: string, today: string) =>
  db.prepare("DELETE FROM closed_nights WHERE closure_id = ? AND night >= ?").run(closureId, today);

/** Keeps a room closed until someone reopens it: one that is closed until it is fixed, and one whose last night has passed. */
export const keepRoomsClosed = (db: Db, today: string): void => immediateTransaction(db, () => {
  const open = db.prepare(`
    SELECT id, room_id AS roomId, (SELECT max(night) FROM closed_nights WHERE closure_id = c.id) AS last FROM room_closures c
    WHERE reopened_at IS NULL AND (until_night IS NULL OR until_night < ?)`).all(today) as { id: string; roomId: string; last: string }[];
  for (const { id, roomId, last } of open) closeNights(db, id, roomId, nightsBetween(addNights(last, 1), addNights(today, NIGHTS_AHEAD)));
});

/** It works an hour ahead, so no night is on sale between a new day and the next run. */
export const extendClosures: JobHandler = {
  everyMs: HOUR_MS,
  async run(_data, { db, now }) {
    keepRoomsClosed(db, workingDay(db, now + HOUR_MS));
  },
};
