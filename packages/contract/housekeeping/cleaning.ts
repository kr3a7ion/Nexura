// Cleaning rooms: dirty, cleaning, clean, and inspected by someone else. Check-out, a move and a reopened room make a room
// dirty. Nobody sets a state by hand.
import { z } from "zod";
import { command } from "../command.ts";
import { PersonId } from "../people/fields.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";

/** A guest can be given a room that is clean or inspected. */
export const CLEANING_STATES = ["dirty", "cleaning", "clean", "inspected"] as const;

/** What an inspector looks at. */
export const CHECKLIST = [
  "Bed made correctly", "Linen clean and pressed", "Bathroom scrubbed", "Toilet disinfected", "Minibar restocked", "Amenities replenished",
  "Floors vacuumed or mopped", "Surfaces dusted", "Mirrors polished", "TV and AC working", "Curtains aligned", "Nothing left behind",
] as const;
/** So many of them must be right. */
export const PASS_MARK = 10;

const ROOM_SCREENS = ["hk-board", "hk-tasks", "hk-schedule", "hk-inspection"];
/** As the screen showed it. The first of two people who change a room wins. */
const AsShown = { roomId: Id, version: z.int().min(0) };
const ROOM_REFUSALS = { NO_SUCH_ROOM: 404, /** `details` has its `state` and `version` now. */ CHANGED: 409 } as const;
/** The guest asked not to be disturbed. */
const NOT_NOW = { DO_NOT_DISTURB: 409 } as const;

/** Gives rooms to cleaners, all or none. A room that was given to someone stays theirs until it is given to another. */
export const assignRooms = command({
  name: "housekeeping.assignRooms",
  screens: ["hk-board", "hk-schedule"],
  input: z.strictObject({ rooms: z.array(z.strictObject({ ...AsShown, /** Null: nobody's. */ cleanerId: PersonId.nullable() })).min(1).max(500) }),
  result: z.object({}),
  refusals: { ...ROOM_REFUSALS, /** They left, or do not clean. */ NOT_A_CLEANER: 409 },
});

export const startCleaning = command({
  name: "housekeeping.startCleaning",
  screens: ["hk-board", "hk-tasks"],
  input: z.strictObject(AsShown),
  result: z.object({ version: z.int() }),
  refusals: { ...ROOM_REFUSALS, ...NOT_NOW, NOT_DIRTY: 409 },
});

export const finishCleaning = command({
  name: "housekeeping.finishCleaning",
  screens: ["hk-board", "hk-tasks"],
  input: z.strictObject(AsShown),
  result: z.object({ version: z.int() }),
  refusals: { ...ROOM_REFUSALS, NOT_STARTED: 409 },
});

/** Passes a clean room, or sends it back to be cleaned again. Never by someone who cleaned it. */
export const inspectRoom = command({
  name: "housekeeping.inspectRoom",
  screens: ["hk-board", "hk-inspection"],
  input: z.strictObject({
    ...AsShown,
    failed: z.array(z.enum(CHECKLIST)).refine((items) => new Set(items).size === items.length, "Name each only once."),
    notes: z.string().trim().max(300).default(""),
  }),
  result: z.object({ isPassed: z.boolean(), version: z.int() }),
  refusals: { ...ROOM_REFUSALS, ...NOT_NOW, NOT_CLEAN: 409, /** It was given to them, also if it was taken back, or they started or finished it. */ OWN_WORK: 403 },
});

/** The room has to be cleaned once more, whatever its state. */
export const cleanAgain = command({
  name: "housekeeping.cleanAgain",
  screens: ["hk-board"],
  input: z.strictObject({ ...AsShown, note: z.string().trim().max(100).default("") }),
  result: z.object({ version: z.int() }),
  refusals: ROOM_REFUSALS,
});

/** The front desk asks for the room of a guest who arrives today before all others. It ends when the room passes, or the guest comes or gets another room. */
export const requestRush = command({
  name: "housekeeping.requestRush",
  screens: ["check-in", "arrivals", "room-assignment"],
  needsToday: true,
  input: z.strictObject({ bookingId: Id }),
  result: z.object({}),
  refusals: { /** Today, into a room that they have already. */ NOT_ARRIVING: 409, ROOM_CLOSED: 409, ALREADY_READY: 409, ALREADY_ASKED: 409 },
});

const Party = {
  adults: z.int(), children: z.int(),
  /** What they asked for with the booking. Null for a cleaner, because it is free text and may hold a name or a phone. */
  requests: z.string().nullable(),
};

/** All that cleaning needs to know of each room. It names no guest. */
export const rooms = read({
  name: "housekeeping.rooms",
  screens: ROOM_SCREENS,
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      roomId: z.string(), number: z.string(), roomTypeId: z.string(),
      state: z.enum(CLEANING_STATES), version: z.int(),
      /** Null: nobody has used the room yet. */
      changedAt: z.int().nullable(),
      note: z.string(),
      cleanerId: z.string().nullable(), cleanerName: z.string().nullable(),
      /** It was given to whoever reads this, or they worked on it, so another person inspects it. */
      isOwnWork: z.boolean(),
      isClosed: z.boolean(),
      isDoNotDisturb: z.boolean(),
      /** Who is in it. `leavesBy`: the time, if they are due out today. */
      guest: z.object({ ...Party, leavesBy: z.string().nullable() }).nullable(),
      /** Who comes today. */
      arrival: z.object({ ...Party, /** Such as 15:30, or empty. */ eta: z.string(), isRush: z.boolean() }).nullable(),
    })),
  }),
});

export const inspections = read({
  name: "housekeeping.inspections",
  screens: ["hk-inspection"],
  query: PAGE,
  result: pageOf(z.object({
    id: z.string(), roomNumber: z.string(), cleanedBy: z.string(), inspectedBy: z.string(), at: z.int(), isPassed: z.boolean(),
    /** As the list said then. */
    failed: z.array(z.string()), notes: z.string(),
  })),
});

/** Who works here, to choose from: who cleans a room, and who goes into one. */
export const staff = read({
  name: "housekeeping.staff",
  screens: ["hk-board", "hk-schedule", "dnd-log"],
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), department: z.string(), isCleaner: z.boolean() })) }),
});
