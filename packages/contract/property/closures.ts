import { z } from "zod";
import type { Refusals } from "../command.ts";
import { command } from "../command.ts";
import { NOTHING, read } from "../read.ts";
import { Id, Night, NIGHTS_AHEAD } from "./fields.ts";

/** Why a room cannot be held for a booking. Every command that holds or moves nights may answer these. */
export const ROOM_REFUSALS = {
  NO_SUCH_ROOM: 404,
  NO_SUCH_ROOM_TYPE: 404,
  /** Every room of the type is taken on some night. `details.nights` names them. */
  NO_ROOM_LEFT: 409,
  /** `details.freeRooms` lists rooms of the type that are free on all the nights. */
  ROOM_TAKEN: 409,
  ROOM_CLOSED: 409,
  /** Rooms are free each night, but no one room for all of them. `details.split` is the best way to share them. */
  NO_SINGLE_ROOM: 409,
  /** There is no night left to move or swap. */
  NO_NIGHTS_LEFT: 422,
  /** Only bookings with one room for all their nights can swap. */
  NOT_ONE_ROOM: 422,
  IN_THE_PAST: 422,
  TOO_FAR_AHEAD: 422,
} as const satisfies Refusals;

/** Bookings that a closed room leaves in trouble, with the nights. */
const Hits = z.array(z.object({
  bookingId: z.string(),
  nights: z.array(z.string()),
  /** True: it is booked into the closed room. False: it has no room yet, and there is no longer one for every such booking. */
  hasRoom: z.boolean(),
}));

/** Closes a room to guests. Bookings in it keep their nights until someone gives them another room. */
export const closeRoom = command({
  name: "property.closeRoom",
  needsToday: true,
  screens: ["work-orders"],
  input: z.strictObject({
    roomId: Id,
    from: Night,
    /** The last night. Null means until it is fixed. A room never opens by itself: after this night it stays closed until reopened. */
    until: Night.nullable(),
    reason: z.string().trim().min(3, "Say why the room is closed.").max(200),
  }),
  result: z.object({
    closureId: z.string(),
    hits: Hits,
  }),
  refusals: {
    NO_SUCH_ROOM: 404, IN_THE_PAST: 422, TOO_FAR_AHEAD: 422, WRONG_ORDER: 422,
    /** The guest in it also has the first of these nights, or should have left already. Move them or check them out first, or close it from the day they leave. */ GUEST_INSIDE: 409,
  },
});

export const reopenRoom = command({
  name: "property.reopenRoom",
  needsToday: true,
  screens: ["work-orders"],
  input: z.strictObject({ closureId: Id }),
  result: z.object({ /** Another closure can still hold the room closed. */ isOpen: z.boolean() }),
  refusals: { NO_SUCH_CLOSURE: 404 },
});

export const closures = read({
  name: "property.closures",
  screens: ["work-orders", "room-types", "availability-board", "reservation-grid", "room-assignment", "hk-board"],
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      id: z.string(), roomId: z.string(), from: z.string(), until: z.string().nullable(), reason: z.string(), at: z.int(),
      hits: Hits,
    })),
  }),
});

/** Every screen that shows free rooms or a booked percentage reads this, so they always agree. */
export const availability = read({
  name: "property.availability",
  screens: [
    "availability-board", "rate-calendar", "reservation-grid", "new-reservation", "walk-in", "group-bookings", "waitlist",
    "dashboard-mgmt", "room-types", "rp-occupancy",
  ],
  query: z.object({ from: Night, nights: z.coerce.number().int().min(1).max(NIGHTS_AHEAD).default(14) }),
  result: z.object({
    items: z.array(z.object({
      night: z.string(), roomTypeId: z.string(),
      total: z.int(),
      /** Without the rooms that are closed that night. */
      toSell: z.int(),
      /** With or without a room yet. */
      booked: z.int(),
      /** Promised to groups or offered to waiting guests, and not booked yet. reservations.holds names them. */
      held: z.int(),
      /** Below zero when more is booked than there are rooms: show "2 over". */
      free: z.int(),
    })),
  }),
});
