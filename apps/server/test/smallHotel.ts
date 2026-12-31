// A hotel's rooms without the server around them, for the functions that hold nights. It must not load
// vitest, because a program that a test starts uses it too.
import path from "node:path";
import { pino } from "pino";
import { runMigrations } from "../src/kernel/migrate.ts";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { holdForGroup } from "../src/kernel/heldRooms.ts";
import { addNights } from "../src/kernel/nights.ts";
import { holdNights, type RoomContext } from "../src/kernel/roomNights.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { addClosure, type Closure } from "../src/modules/property/closures.ts";

/** The working day in these tests. */
export const TODAY = "2026-06-24";

export class Refused extends Error {
  readonly code: string;
  readonly details: any;
  constructor(code: string, message: string, details: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const contextOf = (db: Db, today = TODAY): RoomContext => ({
  db,
  today,
  refuse: (code, message, extra) => new Refused(code, message, extra?.details) as never,
});

export function newDatabase(dataDir: string): Db {
  const db = openDatabase(path.join(dataDir, "hotel.db"));
  runMigrations(db, {
    migrationsDir: path.join(import.meta.dirname, "..", "src", "migrations"),
    backupDir: path.join(dataDir, "backups"),
    log: pino({ level: "silent" }),
  });
  return db;
}

/** Adds room types with their rooms, such as { Standard: ["101", "102"] }. A type's id is its name, and a room's id its number. */
export function addRooms(db: Db, types: Record<string, readonly string[]>): void {
  const addType = db.prepare(`
    INSERT INTO room_types (id, code, name, position, max_guests, beds, size, amenities, description, created_at, created_by, updated_at)
    VALUES (@name, @name, @name, @position, 2, '', '', '[]', '', 0, 'test', 0)`);
  const addRoom = db.prepare("INSERT INTO rooms (id, number, floor, room_type_id, created_at, created_by) VALUES (?, ?, 1, ?, 0, 'test')");
  // Saved together. One by one, each waits for the disk, which takes over a minute for a big hotel on a slow Windows computer.
  db.transaction(() => Object.entries(types).forEach(([name, rooms], position) => {
    addType.run({ name, position });
    for (const room of rooms) addRoom.run(room, room, name);
  }))();
}

/** Adds bookings with these ids, for tests that are only about nights. */
export function addBookings(db: Db, ids: readonly string[]): void {
  db.exec(`
    INSERT OR IGNORE INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('test', 'Test', '', 'Front Desk', 'Staff', 0, 0);
    INSERT OR IGNORE INTO guests (id, number, name, phone, email, nationality, address, company, company_address, company_tin, tier, is_vip, allergy,
      name_key, phone_key, created_at, updated_at) VALUES ('test', 'G-0', 'Test', '', '', '', '', '', '', '', '', 0, '', 'test', '', 0, 0);
    INSERT OR IGNORE INTO rate_plans (id, name, dates, is_on, created_at, created_by, updated_at) VALUES ('test', 'Test', '', 0, 0, 'test', 0);`);
  const add = db.prepare(`
    INSERT OR IGNORE INTO bookings (id, number, guest_id, status, room_type_id, rate_plan_id, arrival, departure, adults, children, source, eta, requests,
      created_at, created_by, updated_at) VALUES (@id, @id, 'test', 'confirmed', (SELECT min(id) FROM room_types), 'test', '2026-01-01', '2026-01-02', 1, 0, 'Phone', '', '', 0, 'test', 0)`);
  db.transaction(() => ids.forEach((id) => add.run({ id })))();
}

/** Closes a room, with all its nights saved together. */
export const closeRoom = (db: Db, closure: Closure, by = { personId: "test", now: 0, today: TODAY }): string =>
  db.transaction(() => addClosure(db, closure, by))();

/** Holds rooms of one type for a group, and makes the group if there is none with that id. */
export function holdGroup(context: RoomContext, groupId: string, roomTypeId: string, from: string, nights: number, held: number): void {
  const { db } = context;
  immediateTransaction(db, () => {
    addBookings(db, []);
    db.prepare(`
      INSERT OR IGNORE INTO groups (id, number, name, kind, organizer, phone, email, stage, contract, rooms_paid_by, deposit_pct, notes,
        arrival, departure, rate_plan_id, cutoff, created_at, created_by, updated_at)
      VALUES (@id, @id, @id, 'Other', '', '', '', 'tentative', 'none', 'group', 0, '', @from, @until, 'test', @from, 0, 'test', 0)`)
      .run({ id: groupId, from, until: addNights(from, nights) });
    holdForGroup(context, groupId, Array.from({ length: nights }, (_, i) => ({ night: addNights(from, i), roomTypeId, held, rateKobo: 1 })));
  });
}

/** Holds nights for a booking, and makes the booking if there is none with that id. */
export function hold(context: RoomContext, booking: Parameters<typeof holdNights>[1] & { groupId?: string }): void {
  immediateTransaction(context.db, () => {
    addBookings(context.db, [booking.bookingId]);
    if (booking.groupId) context.db.prepare("UPDATE bookings SET group_id = ? WHERE id = ?").run(booking.groupId, booking.bookingId);
    holdNights(context, booking);
  });
}
