// A hotel from a backup, on an empty server. Nobody can sign in yet, so this is done at the server computer itself.
import { z } from "zod";
import { command } from "../command.ts";
import { PersonName } from "../people/fields.ts";
import { read } from "../read.ts";
import { secret } from "../secret.ts";

/** Not on the network: nobody has signed in, and the server would show its own password to any computer it is sent to. */
const TypedPath = z.string().trim().min(1, "Choose the backup.").max(600, "Use 600 letters or fewer.")
  .regex(/^(?![\\/]{2})/, "Copy the backup to this computer, or plug its disk in here.");

/** What the first screen offers to restore. The hotel's name and the time are only claims until the rescue code opens the file. */
export const backupsIn = read({
  name: "setup.backupsIn",
  screens: "server computer",
  query: z.object({ folder: TypedPath }),
  result: z.object({
    /** False when there is no such folder. */
    isThere: z.boolean(),
    /** Newest first. */
    items: z.array(z.object({
      file: z.string(),
      hotelName: z.string(),
      madeAt: z.int(),
      bytes: z.int(),
      /** The date on the paper with the rescue code that opens it. */
      codeMadeAt: z.int(),
      /** Made by a newer version of this program. Install that one first. */
      isNewer: z.boolean(),
    })),
  }),
});

/**
 * Brings the hotel back as it was when the backup was made. It works only on a server that holds no hotel. Everyone signs
 * in again, tablets are paired again, and new numbers get other letters, such as RCT-K7QX-00413, so that none is ever on paper
 * twice. The answer comes when the hotel is open.
 */
export const restore = command({
  name: "setup.restore",
  screens: "server computer",
  input: z.strictObject({
    file: TypedPath,
    rescueCode: secret(z.string().max(40)),
    /** Who does this. It is written down, since nobody has signed in. */
    by: PersonName,
  }),
  result: z.object({ /** Show "Restored to 14:45". */ restoredTo: z.int() }),
  refusals: {
    ALREADY_SET_UP: 409,
    /** Another restore is under way. */
    BEING_RESTORED: 409,
    NO_SUCH_FILE: 404,
    NOT_A_BACKUP: 422,
    /** Cut off, damaged, or put together from two backups. Use another one. */
    DAMAGED: 422,
    /** Each backup opens only with the code that was in use when it was made. "details" has codeMadeAt, the date on the right paper. */
    WRONG_CODE: 422,
    NEWER_VERSION: 422,
    DISK_FULL: 422,
    /** Another program held on to the files. The server is empty as before. */
    NOT_IN_PLACE: 409,
  },
});
