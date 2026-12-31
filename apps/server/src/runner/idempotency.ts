import crypto from "node:crypto";
import type { Db } from "../kernel/db.ts";
import { refusal } from "./refusal.ts";

export interface Answer {
  /** What was answered the first time, without its secrets. */
  result: unknown;
  hasSecret: boolean;
}

/** Secrets are left out: from a hash of a short code, the code could be guessed. */
export const hashRequest = (command: string, personId: string | null, input: unknown) =>
  crypto.createHash("sha256").update(JSON.stringify([command, personId, input])).digest("hex");

export function findAnswer(db: Db, key: string, requestHash: string): Answer | null {
  const row = db.prepare("SELECT request_hash, answer, has_secret FROM idempotency_keys WHERE key = ?").get(key) as
    { request_hash: string; answer: string; has_secret: number } | undefined;
  if (!row) return null;
  if (row.request_hash !== requestHash) {
    throw refusal("KEY_REUSED", "This was already used for something else. Try again.");
  }
  return { result: JSON.parse(row.answer), hasSecret: row.has_secret === 1 };
}

export function saveAnswer(db: Db, key: string, requestHash: string, { result, hasSecret }: Answer, at: number): void {
  db.prepare("INSERT INTO idempotency_keys (key, request_hash, answer, has_secret, at) VALUES (?, ?, ?, ?, ?)")
    .run(key, requestHash, JSON.stringify(result), hasSecret ? 1 : 0, at);
}
