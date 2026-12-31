// A hotel's rooms without the server around them, for the functions that hold nights. It must not load
// vitest, because a program that a test starts uses it too.
import path from "node:path";
import { pino } from "pino";
import { runMigrations } from "../src/kernel/migrate.ts";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import type { RoomContext } from "../src/kernel/roomNights.ts";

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
  Object.entries(types).forEach(([name, rooms], position) => {
    addType.run({ name, position });
    for (const room of rooms) addRoom.run(room, room, name);
  });
}
