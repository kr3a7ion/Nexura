import type { Context } from "../../runner/handler.ts";
import { makeDirty } from "./cleaning.ts";
import { reportMove, turnOff } from "./doNotDisturb.ts";
import { endEntry } from "./entries.ts";

export { cleaningOf, makeDirty } from "./cleaning.ts";
export { addCheck, allUndisturbed } from "./doNotDisturb.ts";
export { cleansRooms } from "./staff.ts";

type Writing = Pick<Context, "db" | "now" | "person" | "changed">;

export function guestLeft(context: Writing, bookingId: string, roomId: string): void {
  turnOff(context, bookingId, "left", null);
  makeDirty(context, roomId);
}

/** Do not disturb goes along to the new room. A request to enter was for the old one. */
export function guestMoved(context: Writing, bookingId: string, oldRoomId: string): void {
  endEntry(context, bookingId, "moved");
  reportMove(context, bookingId);
  makeDirty(context, oldRoomId);
}
