import crypto from "node:crypto";
import { promisify } from "node:util";
import type { Secret } from "@hms/contract/secret";
import { KEY_BYTES, sealWith, unsealWith } from "../../kernel/sealing.ts";
import { plainCode } from "../people/public.ts";
import type { Lock } from "./backupFile.ts";

const scrypt = promisify<crypto.BinaryLike, crypto.BinaryLike, number, crypto.ScryptOptions, Buffer>(crypto.scrypt);

/** OWASP's advice for scrypt. Someone who finds a backup can try codes on their own computers, so each try must cost: a third of a second and 128 MB. */
const keyFrom = (code: Secret, salt: Buffer) =>
  scrypt(plainCode(code).reveal(), salt, KEY_BYTES, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });

/** Puts a key behind the code. */
export async function lockKey(code: Secret, key: Buffer): Promise<Lock> {
  const salt = crypto.randomBytes(KEY_BYTES);
  return { salt: salt.toString("base64"), sealed: sealWith(await keyFrom(code, salt), key).toString("base64") };
}

/** Null when it is another code. */
export async function unlockKey(code: Secret, { salt, sealed }: Lock): Promise<Buffer | null> {
  const key = await keyFrom(code, Buffer.from(salt, "base64"));
  try {
    return unsealWith(key, Buffer.from(sealed, "base64"));
  } catch {
    return null;
  }
}
