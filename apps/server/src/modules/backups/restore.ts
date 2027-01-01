import fs from "node:fs";
import path from "node:path";
import { restore as contract } from "@hms/contract/setup/restore";
import type { z } from "zod";
import { businessDate, calendarDay } from "../../kernel/businessDate.ts";
import { databaseIn, UNFINISHED } from "../../kernel/dataFolder.ts";
import { openDatabase, type Db } from "../../kernel/db.ts";
import { openHotelKey, writeHotelKey } from "../../kernel/hotelKey.ts";
import { MIGRATIONS, programVersion, runMigrations } from "../../kernel/migrate.ts";
import { immediateTransaction } from "../../kernel/tx.ts";
import { addAuditLine } from "../../runner/audit.ts";
import { currentEpoch } from "../../runner/epoch.ts";
import { handlePrepared, type Caller } from "../../runner/handler.ts";
import { hasPeople } from "../people/public.ts";
import { DamagedBackup, NotABackup, openBackup, readHead } from "./backupFile.ts";
import { dataDirOf, failureOf } from "./backUp.ts";
import { unlockKey } from "./rescueCode.ts";
import { isWhole } from "./totals.ts";

type Input = z.output<typeof contract.input>;
type Refuse = Caller<typeof contract.refusals>["refuse"];

const restoring = new WeakSet<Db>();

function mustBeEmpty({ db, refuse }: { db: Db; refuse: Refuse }): void {
  if (hasPeople(db)) throw refuse("ALREADY_SET_UP", "This server already holds a hotel. Restore on a server with no hotel on it.");
}

/** Makes the restored hotel complete, in the folder where the backup was opened. */
function completeHotel(folder: string, restoredTo: number, by: string, now: number): void {
  const db = openDatabase(databaseIn(folder));
  try {
    if (!isWhole(db)) throw new DamagedBackup("The database in the backup is damaged.");
    const copies = path.join(folder, "before-upgrade");
    runMigrations(db, { migrationsDir: MIGRATIONS, backupDir: copies });
    fs.rmSync(copies, { recursive: true, force: true });
    openHotelKey(db, folder);
    immediateTransaction(db, () => {
      const n = db.prepare("INSERT INTO restores (at, restored_to, by_name) VALUES (?, ?, ?)").run(now, restoredTo, by).lastInsertRowid as number;
      // The server starts the new epoch, and a new series of numbers, when it opens this hotel, because the mark file is not in a backup.
      addAuditLine(db, {
        at: now, businessDate: businessDate(db), epoch: currentEpoch(db)!, command: contract.name, personId: null, deviceId: null, requestId: null,
        record: "restore", recordId: String(n), before: null, after: JSON.stringify({ restoredTo, by }),
      });
    });
    // All of it in the one file that is then moved.
    db.pragma("journal_mode = DELETE");
  } finally {
    db.close();
  }
}

async function openHotel(input: Input, folder: string, { now, refuse }: Caller<typeof contract.refusals>): Promise<number> {
  const { file, rescueCode } = input;
  const { madeAt, codeMadeAt, schemaVersion, locks } = readHead(file);
  if (schemaVersion > programVersion()) {
    throw refuse("NEWER_VERSION", "A newer version of this program made this backup. Install that version here first.");
  }
  const key = await unlockKey(rescueCode, locks.rescueCode);
  if (!key) throw refuse("WRONG_CODE", `That is not the code of this backup. Look for the paper of ${calendarDay(codeMadeAt)}.`, { field: "rescueCode", details: { codeMadeAt } });
  fs.mkdirSync(folder);
  const { hotelKey } = openBackup(file, key, databaseIn(folder));
  writeHotelKey(folder, hotelKey);
  completeHotel(folder, madeAt, input.by, now);
  return madeAt;
}

/** What a failure means to the person at the computer. Anything unknown stays a fault. */
function explain(err: unknown, refuse: Refuse): unknown {
  if (err instanceof NotABackup) return refuse("NOT_A_BACKUP", err.message, { field: "file" });
  if (err instanceof DamagedBackup) return refuse("DAMAGED", "This backup is cut off or damaged. Nothing was restored. Use another one.", { field: "file" });
  const { code } = err as NodeJS.ErrnoException;
  const failure = failureOf(code);
  if (failure === "DISK_FULL" || failure === "SERVER_DISK_FULL") return refuse("DISK_FULL", "This computer's disk has too little room for the hotel.");
  if (failure === "FOLDER_MISSING" || failure === "FOLDER_CLOSED" || code === "EISDIR") return refuse("NO_SUCH_FILE", "The server can't open that file. Look at the name and the disk.", { field: "file" });
  return err;
}

/** All of it happens in a folder of its own. So until the last step this server still holds no hotel, and after it the whole one. */
export const restore = handlePrepared(
  contract,
  async (input, caller) => {
    const { db, refuse } = caller;
    mustBeEmpty(caller);
    if (restoring.has(db)) throw refuse("BEING_RESTORED", "A hotel is being restored now. Wait for it.");
    restoring.add(db);
    const folder = path.join(dataDirOf(db), UNFINISHED);
    fs.rmSync(folder, { recursive: true, force: true });
    try {
      return { folder, restoredTo: await openHotel(input, folder, caller) };
    } catch (err) {
      fs.rmSync(folder, { recursive: true, force: true });
      throw explain(err, refuse);
    } finally {
      restoring.delete(db);
    }
  },
  (_input, context, { folder, restoredTo }) => {
    try {
      mustBeEmpty(context);
    } catch (err) {
      // It holds the guests of another time, and the key to read them.
      fs.rmSync(folder, { recursive: true, force: true });
      throw err;
    }
    context.openRestored(context.refuse("NOT_IN_PLACE", "Another program held on to the server's files, so nothing was restored. Close other programs, and try again."));
    return { restoredTo };
  },
);
