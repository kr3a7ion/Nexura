import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pino } from "pino";
import { test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { runMigrations } from "../src/kernel/migrate.ts";
import { addNights } from "../src/kernel/nights.ts";
import { billMoney } from "../src/modules/finance/public.ts";
import { readHotel } from "../src/modules/settings/public.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { addClosure } from "../src/modules/property/closures.ts";
import { atDesk } from "./desk.ts";
import { addBookings, addRooms, contextOf, hold, holdGroup, TODAY } from "./smallHotel.ts";
import { tempDir } from "./tempDir.ts";

const SHIPPED = path.join(import.meta.dirname, "..", "src", "migrations");

/** Opens a database as an older version left it. `migrate()` then brings it up to date, or to just before another version. */
function openOlder(before: string) {
  const dir = tempDir();
  const migrationsBefore = (version: string) => {
    const older = path.join(dir, version);
    fs.mkdirSync(older);
    for (const file of fs.readdirSync(SHIPPED)) if (file < version) fs.copyFileSync(path.join(SHIPPED, file), path.join(older, file));
    return older;
  };
  const db = openDatabase(path.join(dir, "hotel.db"));
  const run = (migrationsDir: string) => runMigrations(db, { migrationsDir, backupDir: path.join(dir, "backups"), log: pino({ level: "silent" }) });
  run(migrationsBefore(before));
  return { db, migrate: (until?: string) => run(until ? migrationsBefore(until) : SHIPPED) };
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

  migrate("0006");
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.prepare("SELECT * FROM bookings").get(), { ...booking, group_id: null });
  assert.deepEqual(db.prepare("SELECT * FROM folios").all(), [{ id: "f", number: "FO-2801", booking_id: "A", group_id: null, created_at: 7 }]);
  assert.deepEqual(db.prepare("SELECT * FROM counters ORDER BY name").all().map((row) => Object.values(row as object)),
    [["booking", 2801], ["group", 0], ["guest", 0], ["waitlist", 0]]);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.throws(() => db.prepare("DELETE FROM folios").run(), /FOREIGN KEY/, "entries and payments still refer to it");
  assert.throws(() => db.prepare("INSERT INTO folios VALUES ('x', 'FO-1', NULL, NULL, 7)").run(), /CHECK/);
  migrate();
  holdGroup(contextOf(db), "g", "Standard", TODAY, 1, 1);
  assert.deepEqual(countNights(db, TODAY, 1).map(({ booked, held, free }) => [booked, held, free]), [[1, 1, 0]]);
  db.close();
});

test("bills arrive in a hotel with deposits, a late fee and a group that pays for its rooms", () => {
  const { db, migrate } = openOlder("0006");
  addRooms(db, { Standard: ["101", "102", "103"], Deluxe: ["201"] });
  addBookings(db, ["A", "B", "C", "D", "E", "F"]);
  const [next, after] = [addNights(TODAY, 1), addNights(TODAY, 2)];
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}';
    INSERT INTO groups (id, number, name, kind, organizer, phone, email, stage, contract, rooms_paid_by, deposit_pct, notes, arrival, departure, rate_plan_id, cutoff, created_at, created_by, updated_at)
      VALUES ('G', 'GRP-001', 'Wedding', 'Other', '', '', '', 'confirmed', 'none', 'group', 30, '', '${TODAY}', '${after}', 'test', '${TODAY}', 0, 'test', 0),
             ('R', 'GRP-003', 'Retreat', 'Other', '', '', '', 'confirmed', 'none', 'group', 30, '', '${TODAY}', '${after}', 'test', '${TODAY}', 0, 'test', 0),
             ('H', 'GRP-002', 'Tour', 'Other', '', '', '', 'confirmed', 'none', 'guests', 30, '', '${TODAY}', '${after}', 'test', '${TODAY}', 0, 'test', 0);
    INSERT INTO group_rooms VALUES ('G', '${TODAY}', 'Standard', 2, 3000000, NULL), ('G', '${next}', 'Standard', 2, 3000000, NULL), ('H', '${TODAY}', 'Standard', 1, 3000000, 5), ('R', '${TODAY}', 'Standard', 1, 3000000, 5), ('R', '${next}', 'Standard', 1, 3000000, 5);
    UPDATE bookings SET room_type_id = 'Standard', arrival = '${TODAY}', departure = '${addNights(TODAY, 3)}';
    UPDATE bookings SET group_id = 'G' WHERE id = 'B';
    UPDATE bookings SET group_id = 'H' WHERE id = 'C';
    UPDATE bookings SET status = 'cancelled' WHERE id = 'D';
    UPDATE bookings SET group_id = 'R', late_rate_kobo = 3000000 WHERE id = 'E';
    UPDATE bookings SET group_id = 'R', created_at = 6 WHERE id = 'F';
    INSERT INTO folios VALUES ('fa', 'FO-A', 'A', NULL, 7), ('fb', 'FO-B', 'B', NULL, 7), ('fc', 'FO-C', 'C', NULL, 7), ('fd', 'FO-D', 'D', NULL, 7), ('fg', 'FO-GRP-001', NULL, 'G', 7), ('fh', 'FO-GRP-002', NULL, 'H', 7),
      ('fe', 'FO-E', 'E', NULL, 7), ('ff', 'FO-F', 'F', NULL, 7), ('fr', 'FO-GRP-003', NULL, 'R', 7);
    INSERT INTO room_nights VALUES ('A', '${TODAY}', 'Standard', '101', 3500001, 1, 'planned'), ('B', '${TODAY}', 'Deluxe', '201', 3000000, 1, 'planned'),
      ('B', '${next}', 'Standard', NULL, 3000000, 1, 'planned'), ('B', '${after}', 'Standard', NULL, 3500000, 1, 'planned'),
      ('C', '${TODAY}', 'Standard', NULL, 3000000, 1, 'planned'), ('D', '${TODAY}', 'Standard', NULL, 3500000, 0, 'dropped'),
      ('E', '${TODAY}', 'Standard', '103', 3000000, 1, 'planned'), ('E', '${after}', 'Standard', '103', 3500000, 1, 'planned'),
      ('F', '${TODAY}', 'Standard', '102', 3500000, 1, 'planned');
    INSERT INTO booking_extras VALUES ('A', 0, 'Breakfast', 450000, 'night'), ('D', 0, 'Breakfast', 450000, 'night');
    INSERT INTO payments VALUES ('p1', 2000000, 'cash', '', '${TODAY}', 7, 'test'), ('p2', 900000, 'card', 'POS 1', '${TODAY}', 8, 'test'), ('p3', 1750000, 'cash', '', '${TODAY}', 9, 'test');
    INSERT INTO payment_allocations VALUES ('p1', 'fa', 2000000), ('p2', 'fg', 900000), ('p3', 'fd', 1750000);
    INSERT INTO folio_entries VALUES ('e', 'fd', 'cancellation fee', NULL, 1000000, '${TODAY}', 9, 'test'), ('v', 'fd', 'vat', 'e', 75000, '${TODAY}', 9, 'test');
    INSERT INTO booking_endings VALUES ('D', 'Ill', 1075000, 1075000, 9, 'test');`);
  const kept = () => ["guests", "groups", "group_rooms", "booking_endings", "payments", "bookings", "room_nights", "folios", "folio_entries"]
    .map((table) => db.prepare(`SELECT * FROM ${table}`).all() as object[]);
  const before = kept();

  migrate();
  kept().forEach((rows, i) => rows.forEach((row, j) => assert.deepEqual({ ...row, ...before[i]![j] }, row, "what was there is unchanged")));
  assert.deepEqual(kept().map(({ length }) => length), before.map(({ length }) => length));
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const VAT = (kobo: number) => Math.round(kobo * 1.075);
  const money = (folioId: string) => { const { totalKobo, paidKobo, dueKobo } = billMoney(db, { folioId }); return [totalKobo, paidKobo, dueKobo]; };
  const stayA = VAT(3_500_001) + VAT(450_000 * 3);
  assert.deepEqual(money("fa"), [stayA, 2_000_000, stayA - 2_000_000]);
  assert.deepEqual(money("fb"), [VAT(3_500_000), 0, VAT(3_500_000)], "the group did not hold the last night");
  assert.deepEqual(money("fg"), [VAT(3_000_000) * 2, 900_000, VAT(3_000_000) * 2 - 900_000]);
  assert.deepEqual(money("fc"), [VAT(3_000_000), 0, VAT(3_000_000)], "these guests pay for themselves");
  assert.deepEqual(money("fr"), [VAT(3_000_000), 0, VAT(3_000_000)], "a room picked up before the release is still the group's to pay");
  assert.deepEqual(money("fe"), [VAT(3_500_000), 0, VAT(3_500_000)]);
  assert.deepEqual(money("ff"), [VAT(3_500_000), 0, VAT(3_500_000)], "a guest who joined after the release pays for themselves");
  assert.deepEqual(db.prepare("SELECT id, late_folio_id FROM bookings WHERE late_rate_kobo IS NOT NULL").raw().all(), [["E", "fr"]], "and so is the late fee");
  assert.deepEqual(money("fd"), [1_075_000, 1_750_000, -675_000]);

  // The old deposits have no receipt. New money has the first number, and old money moves like any other.
  const { run, read } = atDesk(db, "test");
  assert.equal(read("finance.bill", { folioId: "fa" }).bill.payments[0].receiptNumber, null);
  const { receiptNumber } = run("finance.takePayment", { folioId: "fa", payments: [{ amountKobo: 1_000_000, method: "cash" }], dueKobo: stayA - 2_000_000 });
  assert.equal(receiptNumber, "RCT-00001");
  const { accountId } = run("finance.openAccount", { name: "Zuma Ltd", contact: "Desk", creditLimitKobo: 90_000_000 });
  const { lines } = read("finance.bill", { folioId: "fa" }).bill;
  const { paidKobo } = run("finance.billCompany", { bookingId: "A", accountId, reference: "PO-1", lineIds: lines.map(({ id }: any) => id), totalKobo: stayA });
  assert.equal(paidKobo, 3_000_000);
  assert.deepEqual(money("fa"), [0, 0, 0]);
  assert.throws(() => db.prepare("UPDATE folio_entries SET amount_kobo = 0").run(), /only added to/);
  db.close();
});
