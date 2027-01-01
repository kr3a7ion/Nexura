import type { NewRoomType } from "@hms/contract/property/roomTypes";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { addPlan, planIds, removePlan } from "./plans.ts";
import { addRoomsTo, addType, removeType, takeRoomOff, typeIds } from "./types.ts";

export { keepRoomsClosed } from "./closures.ts";
export { planPriceOn, quoteStay, saleProblem, shortStayProblem, typePriceOn, type Quote } from "./prices.ts";
export { findType } from "./types.ts";

type SettingUp = Pick<Context, "db" | "now" | "person" | "changed"> & {
  refuse(code: "NAME_TAKEN" | "ROOM_LISTED", message: string, extra?: Extra): AppError;
};

export const hasRooms = (db: Db) => db.prepare("SELECT 1 FROM rooms WHERE removed_at IS NULL").get() !== undefined;

/** Puts these types and rooms in place of all there are, with one rate plan to sell on from the first day. For setup only. */
export function replaceRooms(context: SettingUp, types: readonly (NewRoomType & { rooms: string[] })[]): void {
  const { db } = context;
  for (const id of planIds(db)) removePlan(context, id);
  for (const id of db.prepare("SELECT id FROM rooms WHERE removed_at IS NULL").pluck().all() as string[]) takeRoomOff(context, id);
  for (const id of typeIds(db)) removeType(context, id);
  const roomTypeIds = types.map(({ rooms, ...type }) => {
    const id = addType(context, type);
    addRoomsTo(context, id, rooms);
    return id;
  });
  addPlan(context, { name: "Standard Rate", dates: "Year-round", roomTypeIds, price: null });
}
