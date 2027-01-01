import { z } from "zod";
import type { Audience } from "./command.ts";
import { BILL_SCREENS } from "./finance/bills.ts";
import { DAY_SCREENS } from "./finance/days.ts";
import { REQUEST_SCREENS, WAKE_UP_SCREENS } from "./guestRequests/requests.ts";
import { ALERT_SCREENS } from "./housekeeping/doNotDisturb.ts";
import { BACKUP_SCREENS } from "./it/backups.ts";
import { BOOKING_SCREENS } from "./reservations/fields.ts";
import { KEY_SCREENS } from "./security/keys.ts";

/** The lists a change can belong to, and who hears of it. */
export const TOPICS: Readonly<Record<string, Audience>> = {
  // The hotel's details, a new day in the books, and a clock in doubt.
  hotel: "everyone",
  staff: ["staff-directory", "user-management", "department-levels"],
  roles: ["settings-roles", "user-management", "staff-directory"],
  devices: ["device-management"],
  // Each backup that was made or failed, a new folder and a new rescue code.
  backups: BACKUP_SCREENS,
  // Types and rooms, and how clean each room is.
  rooms: "everyone",
  // Who has Do not disturb on, checks that are due, and going in. Managers hear again when nobody answers. No names and no bookings.
  doNotDisturb: [...ALERT_SCREENS, "in-house-guests", "hk-board", "hk-tasks"],
  // What guests asked for, and a wake-up call at its time and when it is missed. No names.
  guestRequests: [...new Set([...REQUEST_SCREENS, ...WAKE_UP_SCREENS])],
  // What was found, where it went, and that a witness is asked for. No names.
  foundItems: "everyone",
  keys: KEY_SCREENS,
  // Cards that wait for a signature, and the tablets of the desks. The id is the desk's. No names.
  signing: ["check-in", "walk-in", "device-management"],
  rates: ["rate-management", "rate-calendar", "new-reservation", "walk-in", "check-in", "group-bookings", "waitlist", "reservation-grid", "room-types"],
  // Bookings, groups, the waiting list and closed rooms, so also the counts of free rooms. A screen loads counts again when the working day changes.
  nights: [
    ...BOOKING_SCREENS, "availability-board", "rate-calendar", "group-bookings", "waitlist",
    "dashboard-mgmt", "room-types", "rp-occupancy", "work-orders",
  ],
  guests: BOOKING_SCREENS,
  // Requests and answers. The event has no names or amounts, and each person reads only what is for them.
  approvals: "everyone",
  // Bills, payments, receipts, invoices and credit notes, and the companies that pay later.
  bills: [...new Set([...BOOKING_SCREENS, ...BILL_SCREENS])],
  // Closed days, the codes of the accounts, and what was exported.
  days: DAY_SCREENS,
};

/** Who only hears that something in the list changed, with an empty id. A cleaner's board shows who comes today, and no booking. */
export const TOPICS_WITHOUT_ID: Readonly<Record<string, Audience>> = { nights: ["hk-board", "hk-tasks"] };

/**
 * GET /v1/live is a stream of server-sent events. Each has an id, "<epoch>:<seq>". A screen
 * that lost the stream sends the last id in the Last-Event-ID header, as browsers do.
 *
 * - "reload": load everything again. Also the first message to a new screen.
 * - "change": LiveChange below. Read the record to see its content.
 * - "access": what this person may open has changed, or may have changed while the stream was
 *   away. Ask who you are again (people/me), and drop the lists that are closed now.
 * - "heartbeat": every 15 seconds. After 35 seconds without one, the server is out of reach.
 *
 * The stream ends when the person is no longer signed in. A person has at most ten at once.
 *
 * GET /v1/live/tablet is the same for a paired tablet, without "access". It hears only the changes
 * of its own desk, and ends when the tablet is unpaired.
 */
export const LiveChange = z.object({
  epoch: z.string(),
  seq: z.int(),
  topic: z.string(),
  record: z.string(),
  /** Empty for those in TOPICS_WITHOUT_ID. */
  id: z.string(),
  version: z.int(),
  /** Milliseconds since 1970. */
  at: z.int(),
});
export type LiveChange = z.infer<typeof LiveChange>;
