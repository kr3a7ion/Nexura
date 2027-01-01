import * as contract from "@hms/contract/housekeeping/cleaning";
import { handle } from "../../../runner/handler.ts";
import { setCleaning as set } from "../cleaning.ts";

const setCleaning = handle(contract.setCleaning, ({ roomId, state }, context) => {
  if (!context.db.prepare("SELECT 1 FROM rooms WHERE id = ? AND removed_at IS NULL").get(roomId)) throw context.refuse("NO_SUCH_ROOM", "There is no such room.");
  set(context, roomId, state);
  return {};
});

export const cleaningHandlers = [setCleaning];
