import * as contract from "@hms/contract/property/closures";
import { NIGHTS_AHEAD } from "@hms/contract/property/fields";
import { workingDay } from "../../../kernel/businessDate.ts";
import { addNights, sayNight } from "../../../kernel/nights.ts";
import { hitsOf } from "../../../kernel/roomNights.ts";
import { handle } from "../../../runner/handler.ts";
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
  const closureId = addClosure(db, closure, { personId: person.personId, now, today });
  changed({ topic: "nights", record: "roomClosure", id: closureId, version: 1, before: null, after: closure, central: closure });
  return { closureId, hits: hitsOf(db, closureId, today) };
});

const reopenRoom = handle(contract.reopenRoom, ({ closureId }, { db, now, person, changed, refuse }) => {
  const closure = db.prepare(`
    UPDATE room_closures SET reopened_at = ?, reopened_by = ? WHERE id = ? AND reopened_at IS NULL
    RETURNING room_id AS roomId, from_night AS "from", until_night AS until, reason`).get(now, person.personId, closureId) as Closure | undefined;
  if (!closure) throw refuse("NO_SUCH_CLOSURE", "That room was already reopened.");
  const today = workingDay(db, now);
  dropClosedNights(db, closureId, today);
  changed({ topic: "nights", record: "roomClosure", id: closureId, version: 2, before: closure, after: null, central: closure });
  return { isOpen: !db.prepare("SELECT 1 FROM closed_nights WHERE room_id = ? AND night = ?").get(closure.roomId, today) };
});

export const closureHandlers = [closeRoom, reopenRoom];
