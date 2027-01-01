// The files of a hotel, and how a restored hotel takes the place of an empty one.
import fs from "node:fs";
import path from "node:path";

/** Where a restore builds the hotel, and where a backup is made. Both hold readable records of guests. */
export const UNFINISHED = "being-restored";
export const BACKUP_WORK = "backup-work";
/** The same as the first, once it is whole. */
const RESTORED = "restored";
export const databaseIn = (dataDir: string) => path.join(dataDir, "hotel.db");
export const markIn = (dataDir: string) => path.join(dataDir, "last-saved.mark");

/** Removes what a crash left behind. */
export function removeLeftovers(dataDir: string): void {
  for (const name of [UNFINISHED, BACKUP_WORK]) fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
}

/** From here on, the restored hotel is this server's. One step, so that after a crash it is all there or not at all. */
export function adopt(dataDir: string): void {
  if (fs.existsSync(path.join(dataDir, UNFINISHED))) fs.renameSync(path.join(dataDir, UNFINISHED), path.join(dataDir, RESTORED));
}

/** Takes that back. It can't be done any more once the database is in its place, and then it says no. */
export function giveUp(dataDir: string): boolean {
  const from = path.join(dataDir, RESTORED);
  if (fs.existsSync(from) && !fs.existsSync(databaseIn(from))) return false;
  fs.rmSync(from, { recursive: true, force: true });
  removeLeftovers(dataDir);
  return true;
}

/**
 * Puts a hotel that was adopted in its place. Done again after a failure or a crash, it goes on where it stopped. The
 * database goes first: until then the empty hotel is whole, and after that only the restored one is.
 */
export function putInPlace(dataDir: string): void {
  const from = path.join(dataDir, RESTORED);
  if (!fs.existsSync(from)) return;
  if (fs.existsSync(databaseIn(from))) {
    // These belong to the empty database. With the restored one, they would damage it.
    for (const end of ["-wal", "-shm"]) fs.rmSync(databaseIn(dataDir) + end, { force: true });
    fs.renameSync(databaseIn(from), databaseIn(dataDir));
  }
  const others = fs.readdirSync(from);
  // Without the mark, the server sees that the records went back in time.
  if (others.length > 0) fs.rmSync(markIn(dataDir), { force: true });
  for (const name of others) fs.renameSync(path.join(from, name), path.join(dataDir, name));
  fs.rmdirSync(from);
}
