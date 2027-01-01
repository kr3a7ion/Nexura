// The hotel's own key, for what must not be readable in a copy of the database: ID numbers and door codes (section 9.3).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Secret } from "@hms/contract/secret";
import type { Db } from "./db.ts";
import { KEY_BYTES, newKey, sealWith, unsealWith } from "./sealing.ts";
import { immediateTransaction } from "./tx.ts";

const FILE = "hotel.key";

const keys = new WeakMap<Db, Buffer>();

/** Tells two keys apart, and says nothing about them. */
const idOf = (key: Buffer) => crypto.createHash("sha256").update("key id").update(key).digest("hex").slice(0, 16);

/** Empty when there is none. */
const readKey = (file: string) => Buffer.from(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "", "hex");

/** Only the account that runs the server may read it. On Windows the installer sees to that, for the whole folder. */
export function writeHotelKey(dataDir: string, key: string): void {
  const file = path.join(dataDir, FILE);
  const next = `${file}.new`;
  const handle = fs.openSync(next, "w", 0o600);
  fs.writeSync(handle, key);
  fs.fsyncSync(handle);
  fs.closeSync(handle);
  fs.renameSync(next, file);
}

/**
 * Reads the key, and makes it at the first start. Once the database knows a key, no other one will do: with a new one,
 * what is there could never be read again, and nobody would notice. So the server then does not start.
 */
export function openHotelKey(db: Db, dataDir: string): void {
  const file = path.join(dataDir, FILE);
  immediateTransaction(db, () => {
    const known = db.prepare("SELECT key_id FROM hotel").pluck().get() as string | null;
    // An older copy of the database knows no key yet, and the one beside it still fits newer copies. So a file is never replaced.
    if (known === null && !fs.existsSync(file)) writeHotelKey(dataDir, newKey().toString("hex"));
    const key = readKey(file);
    if (key.length !== KEY_BYTES || (known !== null && idOf(key) !== known)) {
      throw new Error(`${file} is missing or damaged, or is not this hotel's. Put the right one back: ID numbers and door codes can't be read without it.`);
    }
    if (known === null) db.prepare("UPDATE hotel SET key_id = ?").run(idOf(key));
    keys.set(db, key);
  });
}

function keyOf(db: Db): Buffer {
  const key = keys.get(db);
  if (!key) throw new Error("The hotel's key was not opened.");
  return key;
}

export const seal = (db: Db, secret: Secret): Buffer => sealWith(keyOf(db), Buffer.from(secret.reveal(), "utf8"));

/** Fails when a byte was changed. */
export const unseal = (db: Db, sealed: Buffer): Secret => new Secret(unsealWith(keyOf(db), sealed).toString("utf8"));

/** For a backup, which carries the key where only the rescue code finds it. */
export const hotelKeyOf = (db: Db): string => keyOf(db).toString("hex");

/** This hotel's mark, for the names of its backups. It says nothing about the key. */
export const hotelMark = (db: Db): string => idOf(keyOf(db)).slice(0, 8);
