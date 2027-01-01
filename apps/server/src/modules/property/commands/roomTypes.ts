import * as contract from "@hms/contract/property/roomTypes";
import { NIGHTS_AHEAD } from "@hms/contract/property/fields";
import type { AppError } from "../../../kernel/appError.ts";
import { workingDay } from "../../../kernel/businessDate.ts";
import { sayNight } from "../../../kernel/nights.ts";
import { countNights } from "../../../kernel/roomCount.ts";
import type { Identity } from "../../../runner/access.ts";
import { handle } from "../../../runner/handler.ts";
import { addRoomsTo, addType, changeType, getType, mustBeNewTypeName, removeType, setTypePrice, takeRoomOff } from "../types.ts";

function mustBeManager(person: Identity, refuse: (code: "NOT_YOURS", message: string) => AppError): void {
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes rooms and their prices.");
}

const addRoomType = handle(contract.addRoomType, (type, context) => {
  mustBeManager(context.person, context.refuse);
  return { roomTypeId: addType(context, type) };
});

const changeRoomType = handle(contract.changeRoomType, ({ roomTypeId, version, ...details }, context) => {
  const { db, person, refuse } = context;
  mustBeManager(person, refuse);
  const current = getType(context, roomTypeId);
  if (current.version !== version) throw refuse("CHANGED", "Someone else changed this room type.", { details: { current } });
  mustBeNewTypeName(context, details.name, roomTypeId);
  return changeType(context, roomTypeId, () => db.prepare(`
    UPDATE room_types SET name = @name, max_guests = @maxGuests, beds = @beds, size = @size, amenities = @amenities,
      description = @description, position = @position WHERE id = @roomTypeId`)
    .run({ ...details, amenities: JSON.stringify(details.amenities), roomTypeId }));
});

const setRoomTypePrice = handle(contract.setRoomTypePrice, ({ roomTypeId, priceKobo, from }, context) => {
  const { db, now, person, refuse } = context;
  mustBeManager(person, refuse);
  getType(context, roomTypeId);
  const today = workingDay(db, now);
  if (from < today) throw refuse("IN_THE_PAST", `A new price can't start before ${sayNight(today)}.`, { field: "from" });
  return changeType(context, roomTypeId, () => setTypePrice(db, roomTypeId, from, priceKobo));
});

const removeRoomType = handle(contract.removeRoomType, ({ roomTypeId }, context) => {
  const { db, now, person, refuse } = context;
  mustBeManager(person, refuse);
  const { name } = getType(context, roomTypeId);
  if (db.prepare("SELECT 1 FROM rooms WHERE room_type_id = ? AND removed_at IS NULL").get(roomTypeId)) {
    throw refuse("IN_USE", `${name} still has rooms. Remove them first.`);
  }
  if (db.prepare("SELECT 1 FROM room_nights WHERE room_type_id = ? AND occupies = 1 AND night >= ?").get(roomTypeId, workingDay(db, now))) {
    throw refuse("IN_USE", `${name} still has bookings. Move them first.`);
  }
  if (db.prepare("SELECT 1 FROM waitlist WHERE room_type_id = ?").get(roomTypeId)) {
    throw refuse("IN_USE", `Guests are still waiting for ${name}. Change the waiting list first.`);
  }
  removeType(context, roomTypeId);
  return {};
});

const addRooms = handle(contract.addRooms, ({ roomTypeId, numbers }, context) => {
  mustBeManager(context.person, context.refuse);
  getType(context, roomTypeId);
  return { roomIds: addRoomsTo(context, roomTypeId, numbers) };
});

const removeRoom = handle(contract.removeRoom, ({ roomId }, context) => {
  const { db, now, person, refuse } = context;
  mustBeManager(person, refuse);
  const room = db.prepare("SELECT number, room_type_id AS roomTypeId FROM rooms WHERE id = ? AND removed_at IS NULL").get(roomId) as
    { number: string; roomTypeId: string } | undefined;
  if (!room) throw refuse("NO_SUCH_ROOM", "There is no such room.");
  const { number, roomTypeId } = room;
  // Also a guest who should have left, and has no night here any more.
  if (db.prepare("SELECT 1 FROM bookings WHERE room_id = ? AND status = 'in house'").get(roomId)) {
    throw refuse("IN_USE", `Someone is still in room ${number}. Check them out or move them first.`);
  }
  const today = workingDay(db, now);
  const booked = db.prepare("SELECT min(night) FROM room_nights WHERE room_id = ? AND occupies = 1 AND night >= ?").pluck().get(roomId, today) as string | null;
  if (booked) throw refuse("IN_USE", `Room ${number} is booked on ${sayNight(booked)}. Move that guest to another room first.`);
  if (db.prepare("SELECT 1 FROM offered_nights WHERE room_id = ?").get(roomId)) {
    throw refuse("IN_USE", `Room ${number} is offered to a guest on the waiting list. End that offer first.`);
  }
  if (db.prepare("SELECT 1 FROM room_closures WHERE room_id = ? AND reopened_at IS NULL").get(roomId)) {
    throw refuse("IN_USE", `Room ${number} is closed. Finish that work first.`);
  }
  takeRoomOff(context, roomId);
  // Bookings with no room yet and groups count too: one of them may need this room.
  const short = countNights(db, today, NIGHTS_AHEAD).find((count) => count.roomTypeId === roomTypeId && count.free < 0);
  if (short) throw refuse("IN_USE", `Room ${number} is needed on ${sayNight(short.night)} for a group, or a booking that has no room yet.`);
  return {};
});

export const roomTypeHandlers = [addRoomType, changeRoomType, setRoomTypePrice, removeRoomType, addRooms, removeRoom];
