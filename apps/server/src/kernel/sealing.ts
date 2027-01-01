// AES-256-GCM: nobody reads it without the key, and a changed byte is noticed.
import crypto from "node:crypto";

export const KEY_BYTES = 32;
export const TAG_BYTES = 16;
const NONCE_BYTES = 12;

export const newKey = (): Buffer => crypto.randomBytes(KEY_BYTES);

export function encrypt(key: Buffer, nonce: Buffer, text: Buffer): Buffer {
  const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([cipher.update(text), cipher.final()]);
  return Buffer.concat([cipher.getAuthTag(), sealed]);
}

/** Fails when a byte was changed, or with another key or nonce. */
export function decrypt(key: Buffer, nonce: Buffer, sealed: Buffer): Buffer {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(sealed.subarray(0, TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(TAG_BYTES)), decipher.final()]);
}

/** With a new random nonce in front, so one key can seal many things. */
export function sealWith(key: Buffer, text: Buffer): Buffer {
  const nonce = crypto.randomBytes(NONCE_BYTES);
  return Buffer.concat([nonce, encrypt(key, nonce, text)]);
}

export const unsealWith = (key: Buffer, sealed: Buffer): Buffer =>
  decrypt(key, sealed.subarray(0, NONCE_BYTES), sealed.subarray(NONCE_BYTES));
