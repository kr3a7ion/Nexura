import * as contract from "@hms/contract/security/keys";
import type { z } from "zod";
import { answer } from "../../runner/reader.ts";

const keys = answer(contract.keys, ({ bookingId }, { db }) => ({
  items: db.prepare(`
    SELECT k.id, k.room_id AS roomId, r.number AS roomNumber, k.kind, k.valid_until AS validUntil, k.ended_at AS endedAt, k.made_at AS madeAt,
           s.name AS "by", k.lock_state AS lock
    FROM door_keys k JOIN rooms r ON r.id = k.room_id JOIN staff s ON s.id = k.made_by WHERE k.booking_id = ? ORDER BY k.id DESC`)
    .all(bookingId) as z.output<typeof contract.keys.result>["items"],
}));

export const keyReaders = [keys];
