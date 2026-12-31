// Room types and the rooms of each.
import crypto from "node:crypto";
import type { NewRoomType } from "@hms/contract/property/roomTypes";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import { changePlan, cover, findPlan, planIds } from "./plans.ts";
import { FROM_THE_START } from "./prices.ts";

type Making<Code extends string> = Pick<Context, "db" | "now" | "person" | "changed"> & {
  refuse(code: Code, message: string, extra?: Extra): AppError;
};

export interface RoomType {
  code: string;
  name: string;
  position: number;
  maxGuests: number;
  beds: string;
  size: string;
  amenities: string[];
  description: string;
  version: number;
  prices: { from: string; priceKobo: number }[];
}

export function findType(db: Db, id: string): RoomType | undefined {
  const row = db.prepare(`
    SELECT code, name, position, max_guests AS maxGuests, beds, size, amenities, description, version FROM room_types
    WHERE id = ? AND removed_at IS NULL`).get(id) as Omit<RoomType, "amenities" | "prices"> & { amenities: string } | undefined;
  return row && {
    ...row,
    amenities: JSON.parse(row.amenities),
    prices: db.prepare(`SELECT from_night AS "from", price_kobo AS priceKobo FROM room_type_prices WHERE room_type_id = ? ORDER BY from_night`)
      .all(id) as RoomType["prices"],
  };
}

export function getType({ db, refuse }: { db: Db; refuse(code: "NO_SUCH_ROOM_TYPE", message: string): AppError }, id: string): RoomType {
  const type = findType(db, id);
  if (!type) throw refuse("NO_SUCH_ROOM_TYPE", "There is no such room type.");
  return type;
}

export const typeIds = (db: Db) => db.prepare("SELECT id FROM room_types WHERE removed_at IS NULL ORDER BY position, id").pluck().all() as string[];

export function mustBeNewTypeName({ db, refuse }: { db: Db; refuse(code: "NAME_TAKEN", message: string, extra: Extra): AppError }, name: string, id = ""): void {
  if (db.prepare("SELECT 1 FROM room_types WHERE lower(name) = lower(?) AND id <> ? AND removed_at IS NULL").get(name, id)) {
    throw refuse("NAME_TAKEN", `There is already a room type called ${name}.`, { field: "name" });
  }
}

/** Three letters of the name, with a number when they are taken: DEL, DEL2. */
function codeFor(db: Db, name: string): string {
  const base = name.replace(/[^a-z]/gi, "").slice(0, 3).toUpperCase() || "RT";
  const isTaken = db.prepare("SELECT 1 FROM room_types WHERE code = ? AND removed_at IS NULL");
  let code = base;
  for (let n = 2; isTaken.get(code); n++) code = base + n;
  return code;
}

export const setTypePrice = (db: Db, id: string, from: string, priceKobo: number) =>
  db.prepare("INSERT OR REPLACE INTO room_type_prices (room_type_id, from_night, price_kobo) VALUES (?, ?, ?)").run(id, from, priceKobo);

export function addType(context: Making<"NAME_TAKEN">, type: NewRoomType): string {
  const { db, now, person, changed } = context;
  mustBeNewTypeName(context, type.name);
  const others = typeIds(db);
  const id = crypto.randomUUIDv7();
  db.prepare(`
    INSERT INTO room_types (id, code, name, position, max_guests, beds, size, amenities, description, created_at, created_by, updated_at)
    VALUES (?, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM room_types WHERE removed_at IS NULL), ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, codeFor(db, type.name), type.name, type.maxGuests, type.beds, type.size, JSON.stringify(type.amenities), type.description,
      now, person.personId, now);
  setTypePrice(db, id, FROM_THE_START, type.priceKobo);
  const { version, ...after } = findType(db, id)!;
  changed({ topic: "rooms", record: "roomType", id, version, before: null, after, central: after });

  for (const planId of planIds(db)) {
    const { roomTypeIds } = findPlan(db, planId)!;
    const coversAll = others.length > 0 && others.every((other) => roomTypeIds.includes(other));
    if (coversAll) changePlan(context, planId, () => cover(db, planId, [...roomTypeIds, id]));
  }
  return id;
}

/** Makes a change to a room type and reports it. */
export function changeType({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, id: string, write: () => void): { version: number } {
  const { version: _, ...before } = findType(db, id)!;
  write();
  db.prepare("UPDATE room_types SET version = version + 1, updated_at = ? WHERE id = ?").run(now, id);
  const { version, ...after } = findType(db, id)!;
  changed({ topic: "rooms", record: "roomType", id, version, before, after, central: after });
  return { version };
}

/** The caller has made sure that it has no rooms. */
export function removeType(context: Pick<Context, "db" | "now" | "changed">, id: string): void {
  const { db, now, changed } = context;
  const { version, ...before } = findType(db, id)!;
  for (const planId of planIds(db)) {
    const left = findPlan(db, planId)!.roomTypeIds.filter((each) => each !== id);
    changePlan(context, planId, () => cover(db, planId, left));
  }
  db.prepare("UPDATE room_types SET version = version + 1, updated_at = ?, removed_at = ? WHERE id = ?").run(now, now, id);
  changed({ topic: "rooms", record: "roomType", id, version: version + 1, before, after: null, central: before });
}

/** The number without its last two digits: 101 is on floor 1, and 1001 on 10. Anything else is on the ground floor. */
const floorOf = (number: string) => Number(number.slice(0, -2)) || 0;

export function addRoomsTo({ db, now, person, changed, refuse }: Making<"ROOM_LISTED">, roomTypeId: string, numbers: readonly string[]): string[] {
  const listed = db.prepare("SELECT 1 FROM rooms WHERE number = ? AND removed_at IS NULL");
  const add = db.prepare("INSERT INTO rooms (id, number, floor, room_type_id, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)");
  return numbers.map((number) => {
    if (listed.get(number)) throw refuse("ROOM_LISTED", `Room ${number} is already on the list.`, { details: { number } });
    const id = crypto.randomUUIDv7();
    const after = { number, floor: floorOf(number), roomTypeId };
    add.run(id, number, after.floor, roomTypeId, now, person.personId);
    changed({ topic: "rooms", record: "room", id, version: 1, before: null, after, central: after });
    return id;
  });
}

/** The caller has made sure that nobody needs it. */
export function takeRoomOff({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, id: string): void {
  const { version, ...before } = db.prepare(`
    UPDATE rooms SET removed_at = ?, version = version + 1 WHERE id = ? RETURNING number, floor, room_type_id AS roomTypeId, version`)
    .get(now, id) as { number: string; floor: number; roomTypeId: string; version: number };
  changed({ topic: "rooms", record: "room", id, version, before, after: null, central: before });
}
