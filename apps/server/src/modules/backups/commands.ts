import fs from "node:fs/promises";
import path from "node:path";
import * as contract from "@hms/contract/it/backups";
import { Secret } from "@hms/contract/secret";
import type { AppError } from "../../kernel/appError.ts";
import { seal } from "../../kernel/hotelKey.ts";
import { newKey } from "../../kernel/sealing.ts";
import type { Identity } from "../../runner/access.ts";
import { handle, handlePrepared, type Context } from "../../runner/handler.ts";
import { isOwner, mustBeOwner, newPaperCode, proveOwn, type Prove } from "../people/public.ts";
import { areOnSameDisk, dataDirOf, failureOf } from "./backUp.ts";
import { lockKey, unlockKey } from "./rescueCode.ts";
import { codeInUse, folderOf, waitingCode } from "./settings.ts";

function mustBeIt({ role }: Identity, refuse: (code: "NOT_YOURS", message: string) => AppError): void {
  if (role !== "IT" && role !== "MGT") throw refuse("NOT_YOURS", "Only IT or a manager looks after backups.");
}

/** Asks for one at once. One that is being made now does not know of a new folder or code, so this one follows it. */
const askForOne = ({ person, addJob }: Context) => addJob("backUp", { askedBy: person.personId });

/** The folder as the computer knows it, after writing something in it. */
async function tryFolder(folder: string): Promise<string> {
  const real = await fs.realpath(folder);
  const file = path.join(real, "hotel.unfinished");
  await fs.writeFile(file, "");
  await fs.rm(file);
  return real;
}

const setBackupFolder = handlePrepared(
  contract.setBackupFolder,
  async ({ folder }, { db, person, refuse }) => {
    mustBeIt(person, refuse);
    if (!path.isAbsolute(folder)) throw refuse("FOLDER_MISSING", "Type the whole path, starting with the disk.", { field: "folder" });
    const dataDir = await fs.realpath(dataDirOf(db));
    let real: string;
    try {
      real = await tryFolder(folder);
    } catch (err) {
      if (failureOf((err as NodeJS.ErrnoException).code) === "FOLDER_MISSING") {
        throw refuse("FOLDER_MISSING", "The server computer has no such folder. Plug the disk in, and make the folder first.", { field: "folder" });
      }
      throw refuse("FOLDER_CLOSED", "The server can't write in that folder. The disk may be full or locked.", { field: "folder" });
    }
    const inside = path.relative(dataDir, real);
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      throw refuse("NOT_THERE", "That is where the hotel's own records are. Choose a folder on another disk.", { field: "folder" });
    }
    return { isOnSameDisk: await areOnSameDisk(real, dataDir) };
  },
  ({ folder }, context, { isOnSameDisk }) => {
    const { db, now, changed } = context;
    const before = folderOf(db);
    db.prepare("UPDATE backup_settings SET folder = ?").run(path.resolve(folder));
    askForOne(context);
    changed({ topic: "backups", record: "backupFolder", id: "folder", version: now, before: { folder: before }, after: { folder, isOnSameDisk } });
    return { isOnSameDisk };
  },
);

const backUpNow = handle(contract.backUpNow, (_input, context) => {
  const { db, now, person, refuse } = context;
  mustBeIt(person, refuse);
  if (!codeInUse(db)) throw refuse("NOT_READY", "The owner has to make the rescue code first. Without it, nobody could open a backup.");
  if (!folderOf(db)) throw refuse("NOT_READY", "Choose the folder for backups first.");
  // Pressing it again while one is being made, or about to be, asks for nothing more.
  const isComing = db.prepare("SELECT 1 FROM jobs WHERE kind = 'backUp' AND run_at <= ? AND data <> '{}'").get(now);
  if (!isComing) askForOne(context);
  return {};
});

/** A new code brings a new key. With the old key, whoever has an old code and an old backup could open every later one. */
const makeRescueCode = (prove: Prove) => handlePrepared(
  contract.makeRescueCode,
  async ({ password }, caller) => {
    const proved = await proveOwn(prove, caller, password);
    mustBeOwner(caller, proved);
    const rescueCode = newPaperCode();
    const key = newKey();
    return { proved, rescueCode, key, lock: await lockKey(rescueCode, key) };
  },
  (_input, context, { proved, rescueCode, key, lock }) => {
    const { db, now, person, changed } = context;
    mustBeOwner(context, proved);
    db.prepare("DELETE FROM rescue_codes WHERE confirmed_at IS NULL").run();
    db.prepare("INSERT INTO rescue_codes (sealed_key, rescue_lock, made_at, made_by) VALUES (?, ?, ?, ?)")
      .run(seal(db, new Secret(key.toString("base64"))), JSON.stringify(lock), now, person.personId);
    changed({ topic: "backups", record: "rescueCode", id: "newest", version: now, before: null, after: { isInUse: false } });
    return { rescueCode, madeAt: now };
  },
);

const confirmRescueCode = handlePrepared(
  contract.confirmRescueCode,
  async ({ rescueCode }, { db, person, refuse }) => {
    if (!isOwner(db, person.personId)) throw refuse("NOT_OWNER", "Only the owner can do this.");
    const waiting = waitingCode(db);
    if (!waiting) throw refuse("NONE_WAITING", "No new code waits to be typed back. Make one first.");
    if (!(await unlockKey(rescueCode, waiting.lock))) throw refuse("WRONG_CODE", "That is not the new code. Look at the paper again, or make another one.", { field: "rescueCode" });
    return waiting;
  },
  (_input, context, { id }) => {
    const { db, now, changed, refuse } = context;
    if (waitingCode(db)?.id !== id) throw refuse("NONE_WAITING", "A newer code was made meanwhile. Type that one.");
    db.prepare("DELETE FROM rescue_codes WHERE id <> ?").run(id);
    db.prepare("UPDATE rescue_codes SET confirmed_at = ? WHERE id = ?").run(now, id);
    if (folderOf(db)) askForOne(context);
    changed({ topic: "backups", record: "rescueCode", id: "newest", version: now, before: null, after: { isInUse: true } });
    return {};
  },
);

export const backupHandlers = (prove: Prove) => [setBackupFolder, backUpNow, makeRescueCode(prove), confirmRescueCode];
