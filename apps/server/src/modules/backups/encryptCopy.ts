// A thread of its own, because a big hotel takes many seconds and the desks must not wait. It encrypts the copy of the
// database, opens the result again, and gives it its name only when it holds the same as the hotel's records.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parentPort, workerData } from "node:worker_threads";
import { openDatabase } from "../../kernel/db.ts";
import { DamagedBackup, openBackup, writeBackup, type ToWrite } from "./backupFile.ts";
import { isWhole, totalsOf, type Totals } from "./totals.ts";

export interface Work {
  copy: string;
  /** The backup under another name, until it is whole. */
  unfinished: string;
  file: string;
  about: ToWrite;
  totals: Totals;
}
export type Done = { bytes: number } | { code: string | undefined; isBad: boolean; why: string };

function encryptCopy({ copy, unfinished, file, about, totals }: Work): number {
  // A key reaches a thread as plain bytes.
  const backupKey = Buffer.from(about.backupKey);
  writeBackup(copy, unfinished, { ...about, backupKey });
  fs.rmSync(copy);
  const opened = path.join(path.dirname(copy), "opened.db");
  openBackup(unfinished, backupKey, opened);
  const db = openDatabase(opened);
  const isGood = isWhole(db) && isDeepStrictEqual(totalsOf(db), totals);
  db.close();
  if (!isGood) throw new DamagedBackup("The backup does not hold the same as the hotel's records.");
  fs.renameSync(unfinished, file);
  return fs.statSync(file).size;
}

let done: Done;
try {
  done = { bytes: encryptCopy(workerData) };
} catch (err) {
  const { code, message } = err as NodeJS.ErrnoException;
  done = { code, isBad: err instanceof DamagedBackup, why: message };
}
parentPort!.postMessage(done);
