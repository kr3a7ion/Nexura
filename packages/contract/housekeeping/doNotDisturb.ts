// Guests who asked not to be disturbed: looking after them, and going in when it can't wait.
import { z } from "zod";
import { Asked } from "../approvals/approvals.ts";
import { command } from "../command.ts";
import { PersonId } from "../people/fields.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";

/** After so long, someone looks after the guest. */
export const WELFARE_HOURS = 24;
/** "no answer" is not seeing them, so the check stays due. */
export const WELFARE_OUTCOMES = ["well", "left alone", "no answer"] as const;
/** Managers are told again when nobody has answered for so long. */
export const ANSWER_MINUTES = 5;
/** An approval that nobody used ends after so long. */
export const USE_MINUTES = 30;
export const ENTRY_REASONS = ["no answer", "repair", "other"] as const;
export const FOUND = ["well", "needs help", "nobody"] as const;
/** "not recorded": nobody said what they found, and a manager closed it. */
export const ENTRY_STATES = ["waiting", "approved", "declined", "ended", "inside", "recorded", "not recorded"] as const;
/** "off": Do not disturb was turned off. */
export const ENDED_BECAUSE = ["off", "moved", "left", "unused", "cancelled"] as const;

/** Whoever hears of a guest who may need help: the desk, Housekeeping, managers and Security. */
export const ALERT_SCREENS = ["dnd-log", "door-history"];

const IN_ROOM = { /** Nobody is in the room, or Do not disturb is off. */ NOT_ON: 409 } as const;
/** For people who write only when they must. */
const Why = z.string().trim().max(300).default("");
const Told = z.string().trim().min(5, "Say what you did and saw.").max(300);

/**
 * Turned on again, it goes on from when it first began, unless someone saw the guest in between. So turning it off and on
 * does not put off a check.
 */
export const setDoNotDisturb = command({
  name: "housekeeping.setDoNotDisturb",
  screens: ["in-house-guests", "dnd-log", "hk-tasks"],
  input: z.strictObject({
    roomId: Id, isOn: z.boolean(),
    /** When it ends by itself, in milliseconds since 1970. */
    until: z.int().nullable().default(null),
    /** Needed to turn it off, or to let it end sooner than was set. The log shows it with the name. */
    reason: Why,
  }),
  result: z.object({}),
  refusals: { NO_GUEST: 409, TIME_PASSED: 422, REASON_NEEDED: 422, /** They asked to go in, and no manager said yes. Someone else may. */ ASKED_BY_THEM: 403 },
});

/** Of any guest who is staying here, also while Do not disturb is off. */
export const recordWelfareCheck = command({
  name: "housekeeping.recordWelfareCheck",
  screens: ["dnd-log"],
  input: z.strictObject({ roomId: Id, outcome: z.enum(WELFARE_OUTCOMES), note: z.string().trim().max(300).default("") })
    .refine(({ outcome, note }) => outcome === "well" || note.length >= 5, { path: ["note"], message: "Say what you did, so the next person knows." }),
  result: z.object({}),
  refusals: { NO_GUEST: 409 },
});

/** Asks the managers. One of them decides on their own screen, with the approvals. */
export const askToEnter = command({
  name: "housekeeping.askToEnter",
  screens: ["dnd-log"],
  input: z.strictObject({ roomId: Id, why: z.enum(ENTRY_REASONS), /** What they did and saw. */ reason: Told }),
  result: Asked,
  refusals: { ...IN_ROOM, /** A request for this guest is open, or staff are inside. */ ALREADY_ASKED: 409, /** A manager said no to the same words. */ NOTHING_NEW: 409 },
});

/** Someone may be in danger: staff go in now, two together, and a manager reviews it after. Also while a request waits. */
export const enterInDanger = command({
  name: "housekeeping.enterInDanger",
  screens: ["dnd-log"],
  input: z.strictObject({ roomId: Id }),
  result: z.object({ entryId: z.string() }),
  refusals: { ...IN_ROOM, ALREADY_INSIDE: 409 },
});

const Two = z.tuple([PersonId, PersonId]).refine(([first, second]) => first !== second, "Two different people must go in.");
const PEOPLE = { /** `details.personId` does not work here. */ NO_SUCH_PERSON: 404 } as const;

/** Two people use the approval, for this one time. If the manager who said yes is one of them, another manager reviews it. */
export const goIn = command({
  name: "housekeeping.goIn",
  screens: ["dnd-log"],
  input: z.strictObject({ entryId: Id, people: Two }),
  result: z.object({}),
  refusals: { ...PEOPLE, /** It was not approved, it ended, or it was used. */ NOT_APPROVED: 409 },
});

/** What they found. It can't be changed afterwards. */
export const recordEntry = command({
  name: "housekeeping.recordEntry",
  screens: ["dnd-log"],
  input: z.strictObject({ entryId: Id, /** Only after going in for danger: until then nobody said who. */ people: Two.nullable().default(null), found: z.enum(FOUND), note: Told }),
  result: z.object({}),
  refusals: { ...PEOPLE, /** Or it was recorded already. */ NOT_INSIDE: 409, PEOPLE_NEEDED: 422 },
});

/** Nobody needs to go in any more. */
export const cancelEntry = command({
  name: "housekeeping.cancelEntry",
  screens: ["dnd-log"],
  input: z.strictObject({ entryId: Id }),
  result: z.object({}),
  refusals: { NOT_OPEN: 409 },
});

/** Of an entry with `needsReview`. One that nobody recorded is closed by it, and then nobody can record it any more. */
export const reviewEntry = command({
  name: "housekeeping.reviewEntry",
  screens: ["dnd-log"],
  input: z.strictObject({ entryId: Id, note: Why }),
  result: z.object({}),
  refusals: { NOTHING_TO_REVIEW: 409, /** Nobody recorded what they found, so the manager says what is known. */ NOTE_NEEDED: 422, /** Only a hotel manager. */ NOT_YOURS: 403, /** They took part, or may be the same person as someone who did. */ TOOK_PART: 403 },
});

/** Everyone who has it on now, the longest first. */
export const doNotDisturb = read({
  name: "housekeeping.doNotDisturb",
  screens: ["dnd-log", "in-house-guests"],
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({
      roomId: z.string(), roomNumber: z.string(),
      /** Null for a cleaner. */
      guestName: z.string().nullable(),
      departure: z.string(), since: z.int(), until: z.int().nullable(),
      isCheckDue: z.boolean(),
      /** The newest first. */
      checks: z.array(z.object({ at: z.int(), by: z.string(), outcome: z.enum(WELFARE_OUTCOMES), /** Null for a cleaner. */ note: z.string().nullable() })),
    })),
  }),
});

/** Each time that it ended, the newest first. */
export const doNotDisturbLog = read({
  name: "housekeeping.doNotDisturbLog",
  screens: ["dnd-log"],
  query: PAGE,
  result: pageOf(z.object({
    id: z.string(), roomNumber: z.string(), /** Null for a cleaner. */ guestName: z.string().nullable(), since: z.int(), endedAt: z.int(),
    /** Null when its time was up or the guest left. */
    endedBy: z.string().nullable(),
    /** Null for a cleaner too. */
    reason: z.string().nullable(),
  })),
});

/** Every time that someone asked to go in, or went in. A cleaner sees only those they took part in. */
export const entries = read({
  name: "housekeeping.entries",
  screens: ["dnd-log"],
  query: PAGE,
  result: pageOf(z.object({
    id: z.string(), roomId: z.string(), roomNumber: z.string(), /** Null for a cleaner. */ guestName: z.string().nullable(),
    state: z.enum(ENTRY_STATES), inDanger: z.boolean(),
    /** Both are null after going in for danger without asking. */
    why: z.enum(ENTRY_REASONS).nullable(), saw: z.string().nullable(),
    askedBy: z.string(), askedAt: z.int(),
    /** Managers were told again. Phone one. */
    toldAgainAt: z.int().nullable(),
    approvalId: z.string().nullable(), decidedBy: z.string().nullable(), decidedAt: z.int().nullable(), decisionNote: z.string(),
    /** When an approval ends that nobody uses. */
    usableUntil: z.int().nullable(),
    endedBecause: z.enum(ENDED_BECAUSE).nullable(),
    enteredAt: z.int().nullable(), people: z.array(z.string()),
    found: z.enum(FOUND).nullable(), note: z.string(), recordedBy: z.string().nullable(), recordedAt: z.int().nullable(),
    needsReview: z.boolean(), reviewedBy: z.string().nullable(), reviewedAt: z.int().nullable(), reviewNote: z.string(),
  })),
});

/** What can't wait, with a room and no name. "danger" stays until someone records what they found or a manager reviews it, and "needs help" for a day. */
export const alerts = read({
  name: "housekeeping.alerts",
  screens: ALERT_SCREENS,
  query: NOTHING,
  result: z.object({ items: z.array(z.object({ kind: z.enum(["check due", "danger", "needs help"]), roomId: z.string(), roomNumber: z.string(), since: z.int() })) }),
});
