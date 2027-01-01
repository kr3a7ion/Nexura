// Cards and door codes of guests. Check-in and check-out never wait for a lock: a key is made or ended here, and a job tells
// the lock (section 8.5).
import crypto from "node:crypto";
import type { KeyChoice } from "@hms/contract/security/keys";
import { Secret } from "@hms/contract/secret";
import type { Db } from "../../kernel/db.ts";
import { seal, unseal } from "../../kernel/hotelKey.ts";
import type { Context } from "../../runner/handler.ts";

const CODE_LENGTH = 6;

type Writing = Pick<Context, "db" | "now" | "person" | "changed" | "addJob">;

export interface DoorKey {
  id: string;
  bookingId: string;
  roomId: string;
  kind: "card" | "code";
  sealedCode: Buffer | null;
  validUntil: number;
  lockState: "working" | "offline" | "failed" | "done";
  version: number;
  endedAt: number | null;
}

const KEY = `
  SELECT id, booking_id AS bookingId, room_id AS roomId, kind, sealed_code AS sealedCode, valid_until AS validUntil, lock_state AS lockState,
         version, ended_at AS endedAt FROM door_keys`;

export const findKey = (db: Db, id: string) => db.prepare(`${KEY} WHERE id = ?`).get(id) as DoorKey | undefined;

const keysInUse = (db: Db, bookingId: string) => db.prepare(`${KEY} WHERE booking_id = ? AND ended_at IS NULL ORDER BY id`).all(bookingId) as DoorKey[];

/** The code is never part of it. */
const recordOf = ({ id: _, version: __, sealedCode: ___, ...key }: DoorKey) => key;

/** Changes a key and reports it. It stays in the hotel: central hears nothing of keys. */
export function changeKey({ db, changed }: Pick<Writing, "db" | "changed">, before: DoorKey, change: Partial<Pick<DoorKey, "validUntil" | "lockState">>): void {
  const { validUntil, lockState } = { ...before, ...change };
  db.prepare("UPDATE door_keys SET valid_until = ?, lock_state = ?, version = version + 1 WHERE id = ?").run(validUntil, lockState, before.id);
  const after = findKey(db, before.id)!;
  changed({ topic: "keys", record: "doorKey", id: after.id, version: after.version, before: recordOf(before), after: recordOf(after) });
}

/** A code that no other key on this door has, nor one that the lock may still know. */
function newCode(db: Db, roomId: string): Secret {
  const sealed = db.prepare("SELECT sealed_code FROM door_keys WHERE room_id = ? AND (ended_at IS NULL OR lock_state <> 'done') AND sealed_code IS NOT NULL")
    .pluck().all(roomId) as Buffer[];
  const taken = new Set(sealed.map((each) => unseal(db, each).reveal()));
  for (;;) {
    const code = String(crypto.randomInt(10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
    if (!taken.has(code)) return new Secret(code);
  }
}

export function issueKeys(context: Writing, bookingId: string, roomId: string, validUntil: number, { cards, code }: KeyChoice): void {
  const { db, now, person, changed, addJob } = context;
  const kinds: DoorKey["kind"][] = [...Array.from({ length: cards }, () => "card" as const), ...(code ? ["code" as const] : [])];
  for (const kind of kinds) {
    const id = crypto.randomUUIDv7();
    db.prepare("INSERT INTO door_keys (id, booking_id, room_id, kind, sealed_code, valid_until, made_at, made_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, bookingId, roomId, kind, kind === "code" ? seal(db, newCode(db, roomId)) : null, validUntil, now, person.personId);
    changed({ topic: "keys", record: "doorKey", id, version: 1, before: null, after: recordOf(findKey(db, id)!) });
    addJob("tellLock", { keyId: id });
  }
}

/** Whose stay last got a key to this room by then. Every check-in and every move gives one, also two on the same day. */
export const lastGuestIn = (db: Db, roomId: string, at: number) =>
  db.prepare("SELECT booking_id FROM door_keys WHERE room_id = ? AND made_at <= ? ORDER BY made_at DESC, rowid DESC LIMIT 1").pluck().get(roomId, at) as string | undefined;

/** Lets the keys of a stay work until another time. */
export function keepKeysUntil(context: Writing, bookingId: string, validUntil: number): void {
  for (const key of keysInUse(context.db, bookingId)) {
    if (key.validUntil === validUntil) continue;
    changeKey(context, key, { validUntil, lockState: "working" });
    context.addJob("tellLock", { keyId: key.id });
  }
}

/** Ends every key of a stay, and says what there was. The lock is told until it confirms. */
export function endKeys(context: Writing, bookingId: string): KeyChoice {
  const { db, now, person, addJob } = context;
  const ended = keysInUse(db, bookingId);
  for (const key of ended) {
    db.prepare("UPDATE door_keys SET ended_at = ?, ended_by = ? WHERE id = ?").run(now, person.personId, key.id);
    changeKey(context, key, { lockState: "working" });
    addJob("tellLock", { keyId: key.id });
  }
  return { cards: ended.filter(({ kind }) => kind === "card").length, code: ended.some(({ kind }) => kind === "code") };
}
