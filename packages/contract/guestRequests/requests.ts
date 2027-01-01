// What guests ask for during their stay, who brings it and by when. Faults go to Maintenance, and meals to room service.
import { z } from "zod";
import { command } from "../command.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";

/** Each kind, and the department that acts on it. */
export const REQUEST_KINDS = {
  towels: "housekeeping", clean: "housekeeping", bedding: "housekeeping", "extra bed": "housekeeping", laundry: "housekeeping",
  "wake-up": "front-office", "lost key": "front-office", "stay longer": "front-office", diet: "front-office", "pay bill": "front-office", other: "front-office",
} as const;
export type RequestKind = keyof typeof REQUEST_KINDS;
const KINDS = Object.keys(REQUEST_KINDS) as [RequestKind, ...RequestKind[]];
/** They mean nothing without a note. */
const NEED_A_NOTE: readonly RequestKind[] = ["other", "stay longer", "diet"];
export const REQUEST_STATES = ["open", "taken", "done", "not done"] as const;
export const REQUEST_STEPS = ["taken", "no answer", "done", "not done"] as const;

/** Without a time, a request is late after so long. */
export const SOON_MINUTES = 30;
/** Nobody can say sooner than this before the time that the guest is awake. */
export const EARLY_MINUTES = 10;
/** A wake-up call is missed after so long, and managers hear of it. */
export const MISSED_MINUTES = 5;

export const REQUEST_SCREENS = ["guest-requests", "in-house-guests", "check-out", "hk-tasks"];
/** Where a wake-up call rings. */
export const WAKE_UP_SCREENS = ["guest-requests", "in-house-guests", "check-in", "check-out", "dashboard-mgmt"];

const AsShown = { requestId: Id, version: z.int().positive() };
const ACTING_REFUSALS = {
  /** Or it is not for whoever asks. */ NO_SUCH_REQUEST: 404,
  /** `details` has its `state` and `version` now. */ CHANGED: 409,
  /** Another department brings it. */ NOT_YOURS: 403,
} as const;

/** Only for a guest who is staying here. */
export const addRequest = command({
  name: "guestRequests.addRequest",
  screens: ["guest-requests", "in-house-guests"],
  input: z.strictObject({
    bookingId: Id,
    kind: z.enum(KINDS),
    /** How many, such as two towels. A laundry has its own pieces. */
    quantity: z.int().min(1).max(99).default(1),
    /** A cleaner does not get it, because anything can be in it. */
    note: z.string().trim().max(300).default(""),
    /** The next time that the hotel's clock shows this, so 05:30 asked for at 22:00 is tomorrow. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time such as 05:30.").nullable().default(null),
    /** From the hotel's price list. */
    laundry: z.array(z.strictObject({ item: z.string().min(1).max(80), quantity: z.int().min(1).max(500) })).max(100).default([])
      .refine((lines) => new Set(lines.map(({ item }) => item)).size === lines.length, "Name each piece once."),
    /** What the guest was told the laundry costs, with VAT. */
    totalKobo: z.int().min(0).default(0),
  })
    .refine(({ kind, time }) => kind !== "wake-up" || time !== null, { path: ["time"], message: "Say what time to call." })
    .refine(({ kind, note }) => !NEED_A_NOTE.includes(kind) || note !== "", { path: ["note"], message: "Write what the guest asked for." })
    .refine(({ kind, laundry }) => (kind === "laundry") === laundry.length > 0, { path: ["laundry"], message: "Say what is in the laundry, and only for laundry." }),
  result: z.object({ requestId: z.string(), number: z.string(), /** Say the day to the guest: a time that has just passed is tomorrow. */ dueAt: z.int() }),
  refusals: {
    NO_GUEST: 409, /** It is not on the price list. */ NO_SUCH_PIECE: 422, /** `details.totalKobo` is the price with VAT. */ PRICE_CHANGED: 409,
    /** The guest leaves before that time. */ AFTER_STAY: 422,
    /** The server does not know what time it is, so it can't promise a time. */ TIME_UNSURE: 409,
  },
});

/** One person has it. Also takes it over from someone else, as the screen showed. */
export const takeRequest = command({
  name: "guestRequests.takeRequest",
  screens: ["guest-requests", "hk-tasks"],
  input: z.strictObject(AsShown),
  result: z.object({ version: z.int() }),
  refusals: { ...ACTING_REFUSALS, /** They have it. */ ALREADY_YOURS: 409 },
});

/** The guest has it, or answered the wake-up call. Only now laundry goes on the bill, at the price the guest was told. */
export const finishRequest = command({
  name: "guestRequests.finishRequest",
  screens: ["guest-requests", "hk-tasks"],
  input: z.strictObject(AsShown),
  result: z.object({}),
  refusals: { ...ACTING_REFUSALS, /** A wake-up call whose time has not come. */ TOO_EARLY: 409 },
});

/** The phone rang, and the guest did not answer. The call stays loud: try again, or knock. */
export const noteNoAnswer = command({
  name: "guestRequests.noteNoAnswer",
  screens: ["guest-requests"],
  input: z.strictObject({ ...AsShown, note: z.string().trim().max(200).default("") }),
  result: z.object({ version: z.int() }),
  refusals: { ...ACTING_REFUSALS, NOT_A_WAKE_UP: 409, TOO_EARLY: 409 },
});

/** It can't be done, or the guest does not want it any more. A cleaner can't drop laundry, which the guest pays for. */
export const dropRequest = command({
  name: "guestRequests.dropRequest",
  screens: ["guest-requests", "hk-tasks"],
  input: z.strictObject({ ...AsShown, reason: z.string().trim().min(3, "Say why it was not done.").max(300) }),
  result: z.object({}),
  refusals: ACTING_REFUSALS,
});

/**
 * A cleaner gets what is for Housekeeping, in their own rooms and in rooms that nobody has. What says "null for a
 * cleaner" is empty then, and so is every text that someone typed.
 */
const Request = z.object({
  id: z.string(), number: z.string(), version: z.int(),
  /** Null for a cleaner. */
  bookingId: z.string().nullable(),
  /** Null for a cleaner. */
  guestName: z.string().nullable(),
  /** Where the guest is now, or was last. */
  roomNumber: z.string(),
  isDoNotDisturb: z.boolean(),
  kind: z.enum(KINDS), department: z.enum(["front-office", "housekeeping"]), quantity: z.int(),
  /** Null for a cleaner. */
  note: z.string().nullable(),
  laundry: z.array(z.object({ item: z.string(), quantity: z.int() })),
  /** With VAT. Null for a cleaner, and for what costs nothing. */
  totalKobo: z.int().nullable(),
  askedAt: z.int(), askedBy: z.string(),
  /** With `hasTime`, when the guest wants it. Otherwise it is late after this. */
  dueAt: z.int(), hasTime: z.boolean(),
  state: z.enum(REQUEST_STATES),
  /** Who has it, or had it last. */
  takenBy: z.string().nullable(),
  /** The oldest first. */
  steps: z.array(z.object({ kind: z.enum(REQUEST_STEPS), at: z.int(), by: z.string(), /** Null for a cleaner. */ note: z.string().nullable() })),
});

/** Everything that is still to be done, the most urgent first. */
export const openRequests = read({
  name: "guestRequests.openRequests",
  screens: REQUEST_SCREENS,
  query: z.object({ /** Of one guest, such as at check-out. */ bookingId: Id.optional() }),
  result: z.object({ items: z.array(Request) }),
});

/** What was done or not done, the newest first. A cleaner gets what they had themselves. */
export const closedRequests = read({ name: "guestRequests.closedRequests", screens: ["guest-requests"], query: PAGE, result: pageOf(Request) });

/**
 * Wake-up calls to make now. A screen rings as long as one is here: only an answer, a reason or check-out takes it away.
 * Load it again after each live change of guestRequests and of hotel, and every half minute.
 */
export const wakeUps = read({
  name: "guestRequests.wakeUps",
  screens: WAKE_UP_SCREENS,
  query: NOTHING,
  result: z.object({
    /** The server was off and can't tell the time. Every call that is still to come is here, so look at a watch. */
    isTimeUnsure: z.boolean(),
    items: z.array(z.object({
      requestId: z.string(), version: z.int(), roomNumber: z.string(), guestName: z.string(), dueAt: z.int(), note: z.string(),
      isMissed: z.boolean(), noAnswers: z.int(),
      /** They asked for the call, so phone them. If nobody answers, ask to go in. */
      isDoNotDisturb: z.boolean(),
    })),
  }),
});
