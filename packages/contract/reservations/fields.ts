import { z } from "zod";
import { Id, Night } from "../property/fields.ts";

/** The screens where bookings and their guests are shown. */
export const BOOKING_SCREENS = [
  "reservation-grid", "new-reservation", "reservation-search", "cancellation", "arrivals", "departures", "in-house-guests",
  "check-in", "check-out", "walk-in", "room-assignment", "guest-profiles", "folio",
];

export const BOOKING_STATUSES = ["confirmed", "in house", "departed", "cancelled", "no show"] as const;
export const SOURCES = ["Phone", "Walk-in", "Email", "Online", "OTA", "Corporate", "Direct", "Referral"] as const;

/**
 * Which room, from which night on: each one until the next. More than one means that the guest moves,
 * and has agreed to it. A NO_SINGLE_ROOM refusal gives the best list in `details.split`.
 */
export const Rooms = z.array(z.strictObject({ roomId: Id, from: Night })).max(30)
  .refine((rooms) => rooms.every(({ from }, i) => i === 0 || from > rooms[i - 1]!.from), "List the rooms by date.");
export type Rooms = z.output<typeof Rooms>;
