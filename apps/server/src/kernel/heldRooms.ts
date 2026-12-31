// Rooms kept back without a booking: for a group, and for a waiting guest who was offered one (section 4.6).
// They go through the same check as a booking, so a promise is never made twice.
import type { Db } from "./db.ts";
import { mustBeFree, withoutOverbooking, type RoomContext } from "./roomNights.ts";

export interface GroupNight {
  night: string;
  roomTypeId: string;
  /** With the ones the group's guests have taken. */
  held: number;
  rateKobo: number;
}

/** Holds these rooms for a group, in place of all it held before. It must not have begun. */
export function holdForGroup(context: RoomContext<"NO_ROOM_LEFT">, groupId: string, rooms: readonly GroupNight[]): void {
  const { db } = context;
  const before = db.prepare("SELECT night FROM group_rooms WHERE group_id = ?").pluck().all(groupId) as string[];
  const nights = rooms.map(({ night }) => night).sort();
  if (nights.length === 0) throw new Error("A group needs a room.");
  withoutOverbooking(context, [...before, ...nights].sort(), () => {
    db.prepare("DELETE FROM group_rooms WHERE group_id = ?").run(groupId);
    const add = db.prepare("INSERT INTO group_rooms (group_id, night, room_type_id, held, rate_kobo) VALUES (@groupId, @night, @roomTypeId, @held, @rateKobo)");
    for (const each of rooms) add.run({ ...each, groupId });
  }, (roomTypeId) => rooms.find((each) => each.roomTypeId === roomTypeId)!.held);
}

/** Puts the rooms nobody in the group has taken on sale. Returns false when none were held any more. */
export const releaseGroupRooms = (db: Db, groupId: string, now: number): boolean =>
  db.prepare("UPDATE group_rooms SET released_at = ? WHERE group_id = ? AND released_at IS NULL").run(now, groupId).changes > 0;

/** Keeps one room for a waiting guest. */
export function holdForOffer(context: RoomContext, offerId: string, roomId: string, nights: readonly string[]): void {
  withoutOverbooking(context, nights, () => {
    mustBeFree(context, roomId, nights, "");
    const add = context.db.prepare("INSERT INTO offered_nights (night, room_id, offer_id) VALUES (?, ?, ?)");
    for (const night of nights) add.run(night, roomId, offerId);
  });
}

export const dropOffer = (db: Db, offerId: string) => db.prepare("DELETE FROM offered_nights WHERE offer_id = ?").run(offerId);
