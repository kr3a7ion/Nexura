import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pino } from "pino";
import { test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { runMigrations } from "../src/kernel/migrate.ts";
import { billOf } from "../src/modules/finance/public.ts";
import { readHotel } from "../src/modules/settings/public.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { addBookings, addRooms, contextOf, hold, holdGroup, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

const SHIPPED = path.join(import.meta.dirname, "..", "src", "migrations");

/** Opens a database as an older version left it. `migrate()` then brings it up to date. */
function openOlder(before: string) {
  const dir = tempDir();
  const older = path.join(dir, "older");
  fs.mkdirSync(older);
  for (const file of fs.readdirSync(SHIPPED)) if (file < before) fs.copyFileSync(path.join(SHIPPED, file), path.join(older, file));
  const db = openDatabase(path.join(dir, "hotel.db"));
  const run = (migrationsDir: string) => runMigrations(db, { migrationsDir, backupDir: path.join(dir, "backups"), log: pino({ level: "silent" }) });
  run(older);
  return { db, migrate: () => run(SHIPPED) };
}

test("the tables for rooms arrive in a hotel that already has people and settings, and touch neither", () => {
  const { db, migrate } = openOlder("0003");
  db.exec(`
    UPDATE hotel SET name = 'Palm View Lodge', version = 7, set_up_at = 5;
    UPDATE departments SET is_on = 0 WHERE id = 'fleet';
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('p', 'Olu Ade', 'Manager', 'Management', 'Manager', 1, 1);
    INSERT INTO users (person_id, username, password_hash, must_change, role) VALUES ('p', 'olu.ade', 'hash', 0, 'MGT');
    INSERT INTO sessions (id, token_hash, person_id, created_at, expires_at) VALUES ('s', 't', 'p', 1, 2);
    INSERT INTO role_closed_screens (role, screen) VALUES ('FD', 'rate-management');`);
  const kept = () => ["departments", "staff", "users", "sessions", "role_closed_screens"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = kept();

  migrate();
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const { name, version, setUpAt, businessDate, departmentsOn, bookingPolicy, extras } = readHotel(db);
  assert.deepEqual([name, version, setUpAt, businessDate, extras], ["Palm View Lodge", 7, 5, null, []]);
  assert.ok(!departmentsOn.includes("fleet"));
  assert.equal(bookingPolicy.depositNights, 1, "what the hotel never set has its starting value");
  db.close();
});

test("the tables for bookings arrive in a hotel with rooms, prices and closed rooms, which can then take bookings", () => {
  const { db, migrate } = openOlder("0004");
  addRooms(db, { Standard: ["101", "102"], Deluxe: ["201"] });
  db.exec(`
    UPDATE hotel SET name = 'Palm View Lodge', version = 9, set_up_at = 5, business_date = '${TODAY}';
    INSERT INTO room_type_prices VALUES ('Standard', '2000-01-01', 3500000), ('Deluxe', '2000-01-01', 5500000);
    INSERT INTO rate_plans (id, name, dates, is_on, created_at, created_by, updated_at) VALUES ('plan', 'Standard Rate', '', 1, 0, 'p', 0);
    INSERT INTO rate_plan_types VALUES ('plan', 'Standard');
    INSERT INTO extras VALUES (0, 'Breakfast', 450000, 'night');`);
  addClosure(db, { roomId: "201", from: TODAY, until: null, reason: "Broken window" }, { personId: "p", now: 0, today: TODAY });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('schema_migrations', 'room_nights')").pluck().all() as string[];
  const kept = () => tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]);
  const before = kept();

  migrate();
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  hold(contextOf(db), { bookingId: "A", roomTypeId: "Standard", nights: [{ night: TODAY, rateKobo: 1, roomId: "101" }] });
  assert.deepEqual(countNights(db, TODAY, 1).map(({ roomTypeId, free }) => [roomTypeId, free]), [["Standard", 1], ["Deluxe", 0]]);
  assert.throws(() => db.prepare("UPDATE room_nights SET booking_id = 'nobody'").run(), /FOREIGN KEY/);
  assert.throws(() => db.prepare("DELETE FROM bookings").run(), /FOREIGN KEY/);
  db.close();
});

test("groups and the waiting list arrive in a hotel with bookings and money, and every bill keeps its booking", () => {
  const { db, migrate } = openOlder("0005");
  addRooms(db, { Standard: ["101", "102"] });
  addBookings(db, ["A"]);
  db.exec(`
    INSERT INTO room_nights VALUES ('A', '${TODAY}', 'Standard', '101', 3500000, 1, 'planned');
    UPDATE counters SET last = 2801 WHERE name = 'booking';
    INSERT INTO folios VALUES ('f', 'FO-2801', 'A', 7);
    INSERT INTO payments VALUES ('p', 5000, 'cash', '', '${TODAY}', 7, 'test');
    INSERT INTO payment_allocations VALUES ('p', 'f', 5000);
    INSERT INTO folio_entries VALUES ('e', 'f', 'cancellation fee', NULL, 4000, '${TODAY}', 7, 'test'), ('v', 'f', 'vat', 'e', 300, '${TODAY}', 7, 'test');
    INSERT INTO booking_endings VALUES ('A', 'Ill', 4300, 4300, 7, 'test');`);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('schema_migrations', 'folios', 'bookings', 'counters')")
    .pluck().all() as string[];
  const kept = () => tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]);
  const before = kept();
  const booking = db.prepare("SELECT * FROM bookings").get() as object;

  migrate();
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.prepare("SELECT * FROM bookings").get(), { ...booking, group_id: null });
  assert.deepEqual(db.prepare("SELECT * FROM folios").all(), [{ id: "f", number: "FO-2801", booking_id: "A", group_id: null, created_at: 7 }]);
  assert.deepEqual(db.prepare("SELECT * FROM counters ORDER BY name").all().map((row) => Object.values(row as object)),
    [["booking", 2801], ["group", 0], ["guest", 0], ["waitlist", 0]]);
  assert.deepEqual(billOf(db, "A"), { postedKobo: 4300, paidKobo: 5000 });
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.throws(() => db.prepare("DELETE FROM folios").run(), /FOREIGN KEY/, "entries and payments still refer to it");
  assert.throws(() => db.prepare("INSERT INTO folios VALUES ('x', 'FO-1', NULL, NULL, 7)").run(), /CHECK/);
  holdGroup(contextOf(db), "g", "Standard", TODAY, 1, 1);
  assert.deepEqual(countNights(db, TODAY, 1).map(({ booked, held, free }) => [booked, held, free]), [[1, 1, 0]]);
  db.close();
});
