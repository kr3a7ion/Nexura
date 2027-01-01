// The backup file. First a readable head: the hotel, the time, and the backup key behind a lock for each way to open it.
// Now there is one way, the rescue code. Then the hotel's other keys, and the database in pieces, all encrypted.
import crypto from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import { decrypt, encrypt, KEY_BYTES, sealWith, TAG_BYTES, unsealWith } from "../../kernel/sealing.ts";

const MAGIC = Buffer.from("hotel backup 1\n");
const HEAD_AT = MAGIC.length + 4;
const LONGEST_HEAD = 64 * 1024;
const PIECE_BYTES = 1024 * 1024;

const Base64 = z.base64();
export const Lock = z.strictObject({ salt: Base64, sealed: Base64 });
export type Lock = z.infer<typeof Lock>;

const Head = z.strictObject({
  hotelName: z.string(),
  madeAt: z.int(),
  /** The newest migration in the database. */
  schemaVersion: z.int(),
  /** Gives each file a key of its own. */
  salt: Base64,
  locks: z.strictObject({ rescueCode: Lock }),
  /** The date on the paper with the code. */
  codeMadeAt: z.int(),
  keys: Base64,
});
export type Head = z.infer<typeof Head>;

/** The keys that stand beside the database. A hotel is not whole without them. */
const Keys = z.strictObject({ hotelKey: z.hex().length(2 * KEY_BYTES) });
export type Keys = z.infer<typeof Keys>;

export class NotABackup extends Error {}
export class DamagedBackup extends Error {}

/** The head is part of the key. So whoever changes a letter in it, or puts it on another backup, makes the file useless. */
const keyOfFile = (backupKey: Buffer, head: Buffer, { salt }: Head) =>
  Buffer.from(crypto.hkdfSync("sha256", backupKey, Buffer.from(salt, "base64"), crypto.createHash("sha256").update(head).digest(), KEY_BYTES));

/** Each piece knows its place, and the last one knows it is the last. So none can be left out, moved or cut off. */
function nonceOf(piece: number, isLast: boolean): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt32BE(piece);
  nonce[11] = isLast ? 1 : 0;
  return nonce;
}

/** Fills the buffer, or less at the end of the file. */
function readPiece(fd: number, buffer: Buffer, position: number): Buffer {
  let length = 0;
  for (let read = 1; read > 0 && length < buffer.length; length += read) read = fs.readSync(fd, buffer, length, buffer.length - length, position + length);
  return buffer.subarray(0, length);
}

/** A write can stop halfway on a full disk without an error, and only the next one then fails. */
function writeAll(fd: number, bytes: Buffer): void {
  for (let done = 0; done < bytes.length;) done += fs.writeSync(fd, bytes, done);
}

function using<T>(file: string, flags: string, work: (fd: number) => T): T {
  const fd = fs.openSync(file, flags, 0o600);
  try {
    return work(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export interface ToWrite {
  hotelName: string;
  madeAt: number;
  schemaVersion: number;
  locks: Head["locks"];
  codeMadeAt: number;
  backupKey: Buffer;
  keys: Keys;
}

/** It is on the disk when this returns. */
export function writeBackup(database: string, file: string, { backupKey, keys, ...about }: ToWrite): void {
  const head = {
    ...about,
    salt: crypto.randomBytes(KEY_BYTES).toString("base64"),
    keys: sealWith(backupKey, Buffer.from(JSON.stringify(keys))).toString("base64"),
  } satisfies Head;
  const headBytes = Buffer.from(JSON.stringify(head));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headBytes.length);
  const fileKey = keyOfFile(backupKey, headBytes, head);

  using(database, "r", (from) => using(file, "w", (to) => {
    const size = fs.fstatSync(from).size;
    writeAll(to, Buffer.concat([MAGIC, length, headBytes]));
    const buffer = Buffer.alloc(PIECE_BYTES);
    for (let position = 0, piece = 0; position < size; position += PIECE_BYTES, piece++) {
      writeAll(to, encrypt(fileKey, nonceOf(piece, position + PIECE_BYTES >= size), readPiece(from, buffer, position)));
    }
    fs.fsyncSync(to);
  }));
}

function headOf(fd: number): { head: Head; headBytes: Buffer } {
  const start = readPiece(fd, Buffer.alloc(HEAD_AT), 0);
  const length = start.length === HEAD_AT && start.subarray(0, MAGIC.length).equals(MAGIC) ? start.readUInt32BE(MAGIC.length) : 0;
  if (length === 0 || length > LONGEST_HEAD) throw new NotABackup("This file is not a backup of a hotel.");
  const headBytes = readPiece(fd, Buffer.alloc(length), HEAD_AT);
  try {
    return { head: Head.parse(JSON.parse(headBytes.toString("utf8"))), headBytes };
  } catch (err) {
    throw new DamagedBackup("The start of the backup can't be read.", { cause: err });
  }
}

/** What the backup says of itself. Nothing proves it before the backup is opened. */
export const readHead = (file: string): Head => using(file, "r", (fd) => headOf(fd).head);

/** Writes the database to another file, and returns the keys that belong beside it. */
export function openBackup(file: string, backupKey: Buffer, database: string): Keys {
  return using(file, "r", (from) => {
    const { head, headBytes } = headOf(from);
    const fileKey = keyOfFile(backupKey, headBytes, head);
    const opened = <T>(work: () => T): T => {
      try {
        return work();
      } catch (err) {
        throw new DamagedBackup("The backup is cut off or damaged.", { cause: err });
      }
    };
    const keys = opened(() => Keys.parse(JSON.parse(unsealWith(backupKey, Buffer.from(head.keys, "base64")).toString("utf8"))));
    const size = fs.fstatSync(from).size;
    const sealedBytes = PIECE_BYTES + TAG_BYTES;
    using(database, "w", (to) => {
      const buffer = Buffer.alloc(sealedBytes);
      let position = HEAD_AT + headBytes.length;
      let piece = 0;
      do {
        const sealed = readPiece(from, buffer, position);
        position += sealedBytes;
        writeAll(to, opened(() => decrypt(fileKey, nonceOf(piece, position >= size), sealed)));
        piece++;
      } while (position < size);
      fs.fsyncSync(to);
    });
    return keys;
  });
}
