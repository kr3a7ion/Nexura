import { z } from "zod";
import { command } from "../command.ts";
import { CHECKED, TypedPassword } from "../people/fields.ts";
import { NOTHING, read } from "../read.ts";
import { secret } from "../secret.ts";

/** IT and managers have this screen. Their home screens ask the same, to warn of a problem. */
export const BACKUP_SCREENS = ["backup-restore"];

/** Why a backup was not made. */
export const BACKUP_FAILURES = [
  /** The disk is not plugged in, or the folder was removed. */
  "FOLDER_MISSING",
  /** The server may not write in the folder. */
  "FOLDER_CLOSED",
  "DISK_FULL",
  /** Too little room on the server's own disk to work in. Commands will soon fail too. */
  "SERVER_DISK_FULL",
  /** The copy did not open again, or did not hold the same as the hotel's records. It was thrown away. */
  "CHECK_FAILED",
  /** Anything else. The server's log has the details. */
  "FAILED",
] as const;

/** The first thing to put right, the worst one first. */
export const BACKUP_PROBLEMS = [
  /** The owner has to make the rescue code first. No backup is made without one. */
  "NO_CODE",
  "NO_FOLDER",
  ...BACKUP_FAILURES,
  /** No good backup for three quarters of an hour. */
  "LATE",
  /** Backups are made, but on the disk that holds the hotel's records too. When it breaks, both are gone. */
  "SAME_DISK",
] as const;

/**
 * Where backups go: a folder on a second disk, as the server computer names it, such as E:\backups. It must exist. The
 * first backup is made at once. Backups in the folder used before stay there, and nobody removes them.
 */
export const setBackupFolder = command({
  name: "it.setBackupFolder",
  screens: BACKUP_SCREENS,
  input: z.strictObject({ folder: z.string().trim().min(1, "Choose a folder.").max(400, "Use 400 letters or fewer.") }),
  result: z.object({ /** Warn about it: one broken disk then takes the hotel and its backups. */ isOnSameDisk: z.boolean() }),
  refusals: { NOT_YOURS: 403, FOLDER_MISSING: 422, FOLDER_CLOSED: 422, /** Inside the folder with the hotel's own records. */ NOT_THERE: 422 },
});

/** Makes one now. Its result comes as a live event, and is then in it.backups. */
export const backUpNow = command({
  name: "it.backUpNow",
  screens: BACKUP_SCREENS,
  input: z.strictObject({}),
  result: z.object({}),
  refusals: { NOT_YOURS: 403, /** There is no rescue code or no folder yet. */ NOT_READY: 422 },
});

/**
 * The rescue code opens the hotel's backups on another computer. Only the owner makes one, and it is shown once: print it
 * with its date for the safe. It is not the reset code of the owner's password.
 *
 * Nothing uses it before the owner types it back (it.confirmRescueCode). Until then backups go on with the code before it.
 * So if this answer never arrives, or the printer fails, nothing is lost: make another one.
 */
export const makeRescueCode = command({
  name: "it.makeRescueCode",
  screens: BACKUP_SCREENS,
  input: z.strictObject({ password: TypedPassword }),
  result: z.object({ rescueCode: secret(z.string()), /** The date for the paper. */ madeAt: z.int() }),
  refusals: { ...CHECKED, NOT_OWNER: 422 },
});

/**
 * The owner types the new code from the paper. From then on backups use it, and one is made at once. Each backup opens only
 * with the code that was in use when it was made. So keep the older papers, with their dates, as long as the older backups.
 * If someone else saw an old code, remove those backups.
 */
export const confirmRescueCode = command({
  name: "it.confirmRescueCode",
  screens: BACKUP_SCREENS,
  input: z.strictObject({ rescueCode: secret(z.string().max(40)) }),
  result: z.object({}),
  refusals: { NOT_OWNER: 422, /** No new code waits to be typed back. */ NONE_WAITING: 409, WRONG_CODE: 422 },
});

/** From here on, numbers have other letters in front, because the records went back to an earlier copy. */
const NumberSeries = z.object({
  letters: z.string(),
  begunAt: z.int(),
  /** The last ones known of the series before. Later ones may be on paper. Null when there was none. */
  lastReceipt: z.string().nullable(),
  lastInvoice: z.string().nullable(),
  lastCreditNote: z.string().nullable(),
  reason: z.string(),
});

export const backups = read({
  name: "it.backups",
  screens: BACKUP_SCREENS,
  query: NOTHING,
  result: z.object({
    problem: z.enum(BACKUP_PROBLEMS).nullable(),
    folder: z.string().nullable(),
    /** When the rescue code in use was made, and by whom. Null while there is none. */
    rescueCode: z.object({ madeAt: z.int(), by: z.string() }).nullable(),
    /** A newer code that the owner still has to type back. */
    waitingCode: z.object({ madeAt: z.int() }).nullable(),
    lastGoodAt: z.int().nullable(),
    /** Newest first, at most a hundred. */
    items: z.array(z.object({
      id: z.int(),
      at: z.int(),
      bytes: z.int().nullable(),
      /** Null for a good one. */
      failure: z.enum(BACKUP_FAILURES).nullable(),
      /** Who asked for it. Null for one the server made by itself. */
      by: z.string().nullable(),
    })),
    /** The last time the hotel was restored, and to when. What was entered between the two is lost. */
    restored: z.object({ at: z.int(), to: z.int(), by: z.string() }).nullable(),
    /** For the auditor, newest first. */
    numberSeries: z.array(NumberSeries),
  }),
});
