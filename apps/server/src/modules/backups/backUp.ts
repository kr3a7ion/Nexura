import { once } from "node:events";
import fs from "node:fs";
// Anything on the backup disk. One on the network can take long to answer, and the desks must not wait for it.
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { BACKUP_FAILURES } from "@hms/contract/it/backups";
import type { Logger } from "pino";
import type { JobHandler } from "../../jobs/worker.ts";
import { BACKUP_WORK } from "../../kernel/dataFolder.ts";
import type { Db } from "../../kernel/db.ts";
import { hotelKeyOf, hotelMark, unseal } from "../../kernel/hotelKey.ts";
import { readHotel } from "../settings/public.ts";
import type { Done, Work } from "./encryptCopy.ts";
import { toKeep } from "./keep.ts";
import { codeInUse, folderOf } from "./settings.ts";
import { totalsOf } from "./totals.ts";

type Failure = (typeof BACKUP_FAILURES)[number];

const MINUTE_MS = 60_000;
export const BACKUP_EVERY_MS = 15 * MINUTE_MS;
/** How long the list shows a backup that failed. */
const FAILURES_KEPT_MS = 30 * 24 * 60 * MINUTE_MS;

const WHY: Record<string, Failure> = {
  ENOENT: "FOLDER_MISSING", ENOTDIR: "FOLDER_MISSING",
  EACCES: "FOLDER_CLOSED", EPERM: "FOLDER_CLOSED", EROFS: "FOLDER_CLOSED",
  ENOSPC: "DISK_FULL", EDQUOT: "DISK_FULL",
  SQLITE_FULL: "SERVER_DISK_FULL",
};
export const failureOf = (code: string | undefined): Failure => WHY[code ?? ""] ?? "FAILED";

class Failed extends Error {
  readonly failure: Failure;

  constructor(failure: Failure, why: string) {
    super(why);
    this.failure = failure;
  }
}

export const dataDirOf = (db: Db) => path.dirname(db.name);

/** Two folders can also be on two parts of one disk, which the computer shows as two. That can't be seen from here. */
export const areOnSameDisk = async (a: string, b: string): Promise<boolean> => (await stat(a)).dev === (await stat(b)).dev;

const nameOf = (mark: string, at: number) => `hotel-${mark}-${new Date(at).toISOString().replace(/[-:.]/g, "")}.hotelbackup`;

function timeOf(mark: string, name: string): number | null {
  const [, time] = new RegExp(`^hotel-${mark}-(\\d{8}T\\d{9}Z)\\.hotelbackup$`).exec(name) ?? [];
  return time ? Date.parse(time.replace(/(....)(..)(..)T(..)(..)(..)/, "$1-$2-$3T$4:$5:$6.")) : null;
}

/** Removes this hotel's old backups, and nothing else. It runs only after a good one. Returns what it removed. */
async function removeOld(folder: string, mark: string, justMade: number): Promise<string[]> {
  const backups = (await readdir(folder)).flatMap((name) => {
    const at = timeOf(mark, name);
    return at === null ? [] : [{ at, file: path.join(folder, name) }];
  });
  const keep = toKeep(backups.map(({ at }) => at), justMade);
  const old = backups.filter(({ at }) => !keep.has(at)).map(({ file }) => file);
  for (const file of old) await rm(file, { force: true });
  return old;
}

/** Makes a backup, and returns its name and size. The hotel goes on working all the while. */
async function makeBackup(db: Db, folder: string, code: NonNullable<ReturnType<typeof codeInUse>>, now: number): Promise<{ file: string; bytes: number }> {
  const dataDir = dataDirOf(db);
  // A copy that is not encrypted may be only here, beside the records themselves.
  const workDir = path.join(dataDir, BACKUP_WORK);
  fs.rmSync(workDir, { recursive: true, force: true });
  const { bavail, bsize } = fs.statfsSync(dataDir);
  // Without this, the copy could take the last room on the disk, and no desk could save anything.
  if (bavail * bsize < 2 * (db.pragma("page_count", { simple: true }) as number) * (db.pragma("page_size", { simple: true }) as number)) {
    throw new Failed("SERVER_DISK_FULL", "The server's own disk has too little room for a copy.");
  }
  fs.mkdirSync(workDir);
  try {
    const copy = path.join(workDir, "copy.db");
    await db.backup(copy);
    // Nothing else has run since the last page was copied, so the copy is of this very moment.
    const totals = totalsOf(db);
    const file = path.join(folder, nameOf(hotelMark(db), now));
    const work: Work = {
      copy, file, totals,
      unfinished: path.join(folder, `hotel-${hotelMark(db)}.unfinished`),
      about: {
        hotelName: readHotel(db).name,
        madeAt: now,
        schemaVersion: db.prepare("SELECT max(version) FROM schema_migrations").pluck().get() as number,
        locks: { rescueCode: code.lock },
        codeMadeAt: code.madeAt,
        backupKey: Buffer.from(unseal(db, code.sealedKey).reveal(), "base64"),
        keys: { hotelKey: hotelKeyOf(db) },
      },
    };
    const [done] = await once(new Worker(new URL("./encryptCopy.ts", import.meta.url), { workerData: work }), "message") as [Done];
    if ("bytes" in done) return { file, bytes: done.bytes };
    await rm(work.unfinished, { force: true });
    throw new Failed(done.isBad ? "CHECK_FAILED" : failureOf(done.code), done.why);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/** A backup that fails is no failed job: it is written down, screens hear of it, and the next one is tried as usual. */
export const backUp = (log: Logger): JobHandler => ({
  everyMs: BACKUP_EVERY_MS,
  async run(data, { db, now, save }) {
    const folder = folderOf(db);
    const code = codeInUse(db);
    if (!folder || !code) return;
    let made: { file: string; bytes: number } | null = null;
    let failure: Failure | null = null;
    let isOnSameDisk = false;
    let removed: string[] = [];
    try {
      // Also when a disk is not there, its name can lead to an empty folder on this one.
      isOnSameDisk = await areOnSameDisk(folder, dataDirOf(db));
      made = await makeBackup(db, folder, code, now);
    } catch (err) {
      failure = err instanceof Failed ? err.failure : failureOf((err as NodeJS.ErrnoException).code);
      if (db.open) log.error({ err, failure }, "no backup was made");
    }
    if (made) {
      try {
        removed = await removeOld(folder, hotelMark(db), now);
      } catch (err) {
        log.warn({ err }, "old backups could not be removed");
      }
    }
    if (!db.open) return;
    save((changed) => {
      const { lastInsertRowid } = db.prepare("INSERT INTO backups (at, file, bytes, failure, is_on_same_disk, asked_by) VALUES (?, ?, ?, ?, ?, ?)")
        .run(now, made?.file ?? null, made?.bytes ?? null, failure, isOnSameDisk ? 1 : 0, (data as { askedBy?: string }).askedBy ?? null);
      const forget = db.prepare("DELETE FROM backups WHERE file = ?");
      for (const file of removed) forget.run(file);
      db.prepare("DELETE FROM backups WHERE failure IS NOT NULL AND at < ?").run(now - FAILURES_KEPT_MS);
      changed({ topic: "backups", record: "backup", id: String(lastInsertRowid), version: 1, before: null, after: { failure, ...made, isOnSameDisk } });
    });
  },
});
