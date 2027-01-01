import * as contract from "@hms/contract/property/closures";
import { NIGHTS_AHEAD } from "@hms/contract/property/fields";
import { checkOutDay, workingDay } from "../../../kernel/businessDate.ts";
import { addNights, sayNight } from "../../../kernel/nights.ts";
import { hitsOf } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
import { makeDirty } from "../../housekeeping/public.ts";
import { addClosure, dropClosedNights, type Closure } from "../closures.ts";

const closeRoom = handle(contract.closeRoom, (closure, { db, now, person, changed, refuse }) => {
  const { roomId, from, until } = closure;
  if (!db.prepare("SELECT 1 FROM rooms WHERE id = ? AND removed_at IS NULL").get(roomId)) throw refuse("NO_SUCH_ROOM", "There is no such room.");
  const today = workingDay(db, now);
  if (from < today) throw refuse("IN_THE_PAST", `A room can't be closed before ${sayNight(today)}.`, { field: "from" });
  if (until !== null && until < from) throw refuse("WRONG_ORDER", "The last night can't be before the first.", { field: "until" });
  if ((until ?? from) >= addNights(today, NIGHTS_AHEAD)) {
    throw refuse("TOO_FAR_AHEAD", `Close a room for the next ${NIGHTS_AHEAD} nights at most, or until it is fixed.`);
  }
  const inside = db.prepare(`
    SELECT r.number FROM room_nights n JOIN bookings b ON b.id = n.booking_id JOIN rooms r ON r.id = n.room_id
    WHERE n.room_id = ? AND n.night = ? AND n.occupies = 1 AND b.status = 'in house'`).pluck().get(roomId, from) as string | undefined;
  if (inside) throw refuse("GUEST_INSIDE", `The guest in room ${inside} stays over ${sayNight(from)}. Move them to another room first.`);
  // Someone who should have left this room before today has no night that says so.
  const overdue = db.prepare(`
    SELECT r.number FROM bookings b JOIN rooms r ON r.id = b.room_id
    WHERE b.room_id = ? AND b.status = 'in house' AND NOT EXISTS (
      SELECT 1 FROM room_nights n WHERE n.booking_id = b.id AND n.room_id = b.room_id AND n.charge <> 'dropped' AND n.night >= ?)`)
    .pluck().get(roomId, addNights(checkOutDay(db, now), -1)) as string | undefined;
  if (overdue && from === today) throw refuse("GUEST_INSIDE", `The guest in room ${overdue} should have left, and is still in it. Check them out or move them first.`);
  const closureId = addClosure(db, closure, { personId: person.personId, now, today });
  changed({ topic: "nights", record: "roomClosure", id: closureId, version: 1, before: null, after: closure, central: closure });
  return { closureId, hits: hitsOf(db, closureId, today) };
});

const reopenRoom = handle(contract.reopenRoom, ({ closureId }, context) => {
  const { db, now, person, changed, refuse } = context;
  const closure = db.prepare(`
    UPDATE room_closures SET reopened_at = ?, reopened_by = ? WHERE id = ? AND reopened_at IS NULL
    RETURNING room_id AS roomId, from_night AS "from", until_night AS until, reason`).get(now, person.personId, closureId) as Closure | undefined;
  if (!closure) throw refuse("NO_SUCH_CLOSURE", "That room was already reopened.");
  const today = workingDay(db, now);
  dropClosedNights(db, closureId, today);
  // Nobody works in a room and leaves it clean. A closure that had not begun changed nothing.
  if (closure.from <= today) makeDirty(context, closure.roomId, "It was closed: clean it before a guest gets it");
  changed({ topic: "nights", record: "roomClosure", id: closureId, version: 2, before: closure, after: null, central: closure });
  return { isOpen: !db.prepare("SELECT 1 FROM closed_nights WHERE room_id = ? AND night = ?").get(closure.roomId, today) };
});

export const closureHandlers = [closeRoom, reopenRoom];
