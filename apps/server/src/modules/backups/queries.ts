import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { backups as contract, type BACKUP_PROBLEMS } from "@hms/contract/it/backups";
import { backupsIn as backupsInContract } from "@hms/contract/setup/restore";
import type { Db } from "../../kernel/db.ts";
import { programVersion } from "../../kernel/migrate.ts";
import { answer } from "../../runner/reader.ts";
import { refusal } from "../../runner/refusal.ts";
import { hasPeople } from "../people/public.ts";
import { readHead } from "./backupFile.ts";
import { BACKUP_EVERY_MS } from "./backUp.ts";
import { lastRestore } from "./restores.ts";
import { codeInUse, folderOf, waitingCode } from "./settings.ts";

type Answer = z.output<typeof contract.result>;
type Item = Answer["items"][number];

function problemOf(db: Db, now: number, lastGoodAt: number | null): (typeof BACKUP_PROBLEMS)[number] | null {
  const code = codeInUse(db);
  if (!code) return "NO_CODE";
  if (!folderOf(db)) return "NO_FOLDER";
  const last = db.prepare("SELECT failure, is_on_same_disk AS isOnSameDisk FROM backups ORDER BY id DESC LIMIT 1").get() as
    { failure: Item["failure"]; isOnSameDisk: 0 | 1 } | undefined;
  if (last?.failure) return last.failure;
  // One with a date far ahead is from before the clock was put right, and says nothing about now.
  if (Math.abs(now - (lastGoodAt ?? code.confirmedAt!)) > 3 * BACKUP_EVERY_MS) return "LATE";
  return last?.isOnSameDisk ? "SAME_DISK" : null;
}

const backups = answer(contract, (_query, { db, now }) => {
  const lastGoodAt = (db.prepare("SELECT at FROM backups WHERE failure IS NULL ORDER BY id DESC LIMIT 1").pluck().get() ?? null) as number | null;
  const code = codeInUse(db);
  const waiting = waitingCode(db);
  const restore = lastRestore(db);
  return {
    problem: problemOf(db, now, lastGoodAt),
    folder: folderOf(db),
    rescueCode: code && { madeAt: code.madeAt, by: code.by },
    waitingCode: waiting && { madeAt: waiting.madeAt },
    lastGoodAt,
    items: db.prepare("SELECT b.id, b.at, b.bytes, b.failure, s.name AS by FROM backups b LEFT JOIN staff s ON s.id = b.asked_by ORDER BY b.id DESC LIMIT 100").all() as Item[],
    restored: restore && { at: restore.at, to: restore.to, by: restore.by },
    numberSeries: db.prepare("SELECT letters, begun_at AS begunAt, last_receipt AS lastReceipt, last_invoice AS lastInvoice, last_credit_note AS lastCreditNote, reason FROM number_series ORDER BY n DESC").all() as Answer["numberSeries"],
  };
});

/** Files that are no backup, or can't be read, are left out. */
function describe(file: string, newest: number) {
  try {
    const { hotelName, madeAt, codeMadeAt, schemaVersion } = readHead(file);
    return [{ file, hotelName, madeAt, codeMadeAt, bytes: fs.statSync(file).size, isNewer: schemaVersion > newest }];
  } catch {
    return [];
  }
}

const backupsIn = answer(backupsInContract, ({ folder }, { db }) => {
  // Once there is a hotel, a browser at this computer learns no more here than anywhere else.
  if (hasPeople(db)) throw refusal("NOT_ALLOWED", "This server already holds a hotel.");
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return { isThere: false, items: [] };
  }
  const newest = programVersion();
  const items = names.filter((name) => name.endsWith(".hotelbackup")).flatMap((name) => describe(path.join(folder, name), newest));
  return { isThere: true, items: items.toSorted((a, b) => b.madeAt - a.madeAt) };
});

export const backupReaders = [backups, backupsIn];
