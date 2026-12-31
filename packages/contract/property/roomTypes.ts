import { z } from "zod";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";
import { Id, Night, Price, RoomNumber } from "./fields.ts";

const RoomTypeDetails = z.strictObject({
  name: z.string().trim().min(1, "Name the room type.").max(40, "Use 40 letters or fewer."),
  maxGuests: z.int().min(1, "Say how many guests the room sleeps, from 1 to 12.").max(12, "Say how many guests the room sleeps, from 1 to 12.").default(2),
  beds: z.string().trim().max(80).default(""),
  size: z.string().trim().max(40).default(""),
  amenities: z.array(z.string().trim().min(1).max(60)).max(60).default([]),
  description: z.string().trim().max(500).default(""),
});

export const NewRoomType = RoomTypeDetails.extend({ /** A night, before VAT. */ priceKobo: Price });
export type NewRoomType = z.output<typeof NewRoomType>;

/** Rate plans that covered every type also cover the new one. */
export const addRoomType = command({
  name: "property.addRoomType",
  screens: ["room-types"],
  input: NewRoomType,
  result: z.object({ roomTypeId: z.string() }),
  refusals: { NOT_YOURS: 403, NAME_TAKEN: 409 },
});

export const changeRoomType = command({
  name: "property.changeRoomType",
  screens: ["room-types"],
  input: RoomTypeDetails.extend({
    roomTypeId: Id,
    /** The version the form was opened with. */
    version: z.int().positive(),
    /** Its place in lists, from 1. */
    position: z.int().min(1).max(1000),
  }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, CHANGED: 409, NAME_TAKEN: 409 },
});

/** A plan sold at the types' own prices follows. In other plans the type keeps its share of the plan's price. */
export const setRoomTypePrice = command({
  name: "property.setRoomTypePrice",
  screens: ["room-types", "rate-management"],
  input: z.strictObject({ roomTypeId: Id, priceKobo: Price, /** The first night at this price. */ from: Night }),
  result: z.object({ version: z.int() }),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, IN_THE_PAST: 422 },
});

export const removeRoomType = command({
  name: "property.removeRoomType",
  screens: ["room-types"],
  input: z.strictObject({ roomTypeId: Id }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, IN_USE: 422 },
});

export const addRooms = command({
  name: "property.addRooms",
  screens: ["room-types"],
  input: z.strictObject({ roomTypeId: Id, numbers: z.array(RoomNumber).min(1, "Enter a room number: up to 6 letters or digits.").max(500) }),
  result: z.object({ roomIds: z.array(z.string()) }),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM_TYPE: 404, ROOM_LISTED: 409 },
});

/** Refused while the room is booked, closed, or needed for a booking that has no room yet. */
export const removeRoom = command({
  name: "property.removeRoom",
  screens: ["room-types"],
  input: z.strictObject({ roomId: Id }),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, NO_SUCH_ROOM: 404, IN_USE: 422 },
});

export const roomTypes = read({
  name: "property.roomTypes",
  screens: "everyone",
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      id: z.string(), code: z.string(), name: z.string(), position: z.int(), maxGuests: z.int(), beds: z.string(), size: z.string(),
      amenities: z.array(z.string()), description: z.string(), version: z.int(), rooms: z.int(),
      /** Its own price on the working day, before VAT. */
      priceKobo: z.int(),
      /** Prices already set for later. */
      later: z.array(z.object({ from: z.string(), priceKobo: z.int() })),
    })),
  }),
});

export const rooms = read({
  name: "property.rooms",
  screens: "everyone",
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ id: z.string(), number: z.string(), floor: z.int(), roomTypeId: z.string() })) }),
});
