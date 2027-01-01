import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pino } from "pino";
import { onTestFinished, test, vi } from "vitest";
import { timeOn } from "../src/kernel/businessDate.ts";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { runMigrations } from "../src/kernel/migrate.ts";
import { addNights } from "../src/kernel/nights.ts";
import { billMoney } from "../src/modules/finance/public.ts";
import { readHotel } from "../src/modules/settings/public.ts";
import { countNights } from "../src/kernel/roomCount.ts";
import { atDesk } from "./desk.ts";
import { addBookings, addRooms, closeRoom, contextOf, hold, holdGroup, TODAY } from "./smallHotel.ts";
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

/** Without the rows that later parts add to tables that were there. */
const LATER = ["withholding-2025", "credit note", "request", "found item"];
const rowsOf = (db: Db, table: string) => (db.prepare(`SELECT * FROM "${table}"`).all() as { id?: string; name?: string }[])
  .filter(({ id, name }) => !LATER.includes(id ?? name ?? "")) as object[];

test("the tables for rooms arrive in a hotel that already has people and settings, and touch neither", () => {
  const { db, migrate } = openOlder("0003");
  db.exec(`
    UPDATE hotel SET name = 'Palm View Lodge', version = 7, set_up_at = 5;
    UPDATE departments SET is_on = 0 WHERE id = 'fleet';
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('p', 'Olu Ade', 'Manager', 'Management', 'Manager', 1, 1);
    INSERT INTO users (person_id, username, password_hash, must_change, role) VALUES ('p', 'olu.ade', 'hash', 0, 'MGT');
    INSERT INTO sessions (id, token_hash, person_id, created_at, expires_at) VALUES ('s', 't', 'p', 1, 2);
    INSERT INTO role_closed_screens (role, screen) VALUES ('FD', 'rate-management');`);
  const kept = () => ["departments", "staff", "sessions", "role_closed_screens"].map((table) => db.prepare(`SELECT * FROM ${table}`).all())
    .concat(db.prepare("SELECT person_id, username, password_hash, must_change, role FROM users").all());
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
  closeRoom(db, { roomId: "201", from: TODAY, until: null, reason: "Broken window" }, { personId: "p", now: 0, today: TODAY });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('number_gaps', 'schema_migrations', 'room_nights')").pluck().all() as string[];
  const kept = () => tables.map((table) => rowsOf(db, table));
  const before = kept();

  migrate();
  kept().forEach((rows, i) => assert.deepEqual(rows.map((row, j) => ({ ...row, ...before[i]![j] })), rows, `${tables[i]}: what was there is unchanged`));
  assert.deepEqual(kept().map(({ length }) => length), before.map(({ length }) => length));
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
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('number_gaps', 'schema_migrations', 'folios', 'bookings', 'counters')")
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

test("discounts, voids and refunds arrive in a hotel with moved, paid and invoiced bills", () => {
  const { db, migrate } = openOlder("0007");
  addRooms(db, { Standard: ["101"] });
  addBookings(db, ["A", "B"]);
  db.exec("UPDATE bookings SET status = 'in house' WHERE id = 'A'");
  const entry = (id: string, folio: string, kind: string, amount: number, rest: { of?: string; answers?: string; from?: string } = {}) => db.prepare(`
    INSERT INTO folio_entries (id, folio_id, booking_id, kind, category, description, night, quantity, of_entry_id, answers_id, moved_from_id, amount_kobo, business_date, created_at, created_by)
    VALUES (?, ?, 'A', ?, 'Bar', 'Wine', NULL, 1, ?, ?, ?, ?, '${TODAY}', 7, 'test')`).run(id, folio, kind, rest.of ?? null, rest.answers ?? null, rest.from ?? null, amount);
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}';
    UPDATE counters SET last = 1 WHERE name IN ('receipt', 'invoice');
    INSERT INTO staff (id, name, job_title, department, level, created_at, created_by, updated_at) VALUES ('m', 'Manager', '', 'Management', 'Manager', 1, NULL, 1), ('d', 'Desk', '', 'Front Desk', 'Staff', 2, 'm', 1), ('o', 'Owner', '', 'Management', 'Manager', 1, NULL, 1);
    INSERT INTO users (person_id, username, password_hash, must_change, role) VALUES ('m', 'm', 'h', 0, 'MGT'), ('d', 'd', 'h', 0, 'FD'), ('o', 'o', 'h', 0, 'MGT');
    INSERT INTO audit_log (n, at, epoch, command, person_id, record, record_id, previous_hash, hash) VALUES
      (1, 10, 'e', 'people.resetPassword', 'o', 'person', 'm', '', ''), (2, 20, 'e', 'people.resetPassword', 'd', 'person', 'm', '', ''),
      (3, 30, 'e', 'people.resetPassword', 'm', 'person', 'o', '', ''), (4, 40, 'e', 'people.useResetCode', 'o', 'person', 'o', '', '');
    INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, created_at, created_by, updated_at) VALUES ('Z', 'CL-001', 'Zuma', 'zuma', '', '', '', 100000000, 0, 'test', 0);
    INSERT INTO folios (id, number, booking_id, account_id, created_at) VALUES ('fa', 'FO-A', 'A', NULL, 7), ('fb', 'FO-B', 'B', NULL, 7), ('fz', 'FO-A-2', 'A', 'Z', 8);
    INSERT INTO room_nights (booking_id, night, room_type_id, rate_kobo, occupies, charge) VALUES ('B', '${TODAY}', 'Standard', 1000000, 1, 'planned');
    INSERT INTO documents VALUES ('r', 'receipt', 1, 'RCT-00001', 'fa', 500000, '{}', '${TODAY}', 7, 'test'), ('i', 'invoice', 1, 'INV-00001', 'fz', 107500, '{}', '${TODAY}', 7, 'test');
    INSERT INTO payments VALUES ('p1', 300000, 'card', 'POS 1', '${TODAY}', 7, 'test', 'r'), ('p2', 200000, 'cash', '', '${TODAY}', 7, 'test', 'r');
    INSERT INTO payment_allocations VALUES ('a1', 'p1', 'fa', 300000, 7, 'test'), ('a2', 'p2', 'fa', 200000, 7, 'test'), ('a3', 'p2', 'fa', -50000, 8, 'test'), ('a4', 'p2', 'fz', 50000, 8, 'test');`);
  entry("w", "fa", "charge", 100_000);
  entry("wv", "fa", "vat", 7_500, { of: "w" });
  entry("x", "fa", "charge", -100_000, { answers: "w" });
  entry("xv", "fa", "vat", -7_500, { of: "x", answers: "wv" });
  entry("y", "fz", "charge", 100_000, { from: "w" });
  entry("yv", "fz", "vat", 7_500, { of: "y", from: "wv" });
  entry("z", "fa", "charge", 50_000);
  entry("zv", "fa", "vat", 3_750, { of: "z" });
  db.prepare("INSERT INTO invoice_entries VALUES ('y', 'i')").run();
  const kept = () => ["staff", "folio_entries", "invoice_entries", "payments", "payment_allocations", "documents", "room_nights", "folios", "accounts"]
    .map((table) => db.prepare(`SELECT * FROM ${table}`).all() as object[]);
  const before = kept();
  const { run, read } = atDesk(db, "d", "FD");

  migrate();
  kept().forEach((rows, i) => assert.deepEqual(rows.map((row, j) => ({ ...row, ...before[i]![j] })), rows, "what was there is unchanged"));
  assert.deepEqual(kept().map(({ length }) => length), before.map(({ length }) => length));
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.deepEqual(db.prepare("SELECT person_id, given_by, at, is_new FROM password_givers ORDER BY n").raw().all(),
    [["m", null, 1, 1], ["o", null, 1, 1], ["d", "m", 2, 1], ["m", "o", 10, 0], ["m", "d", 20, 0], ["o", "m", 30, 0], ["o", null, 40, 0]], "who gave each password, in order");

  const lineIds = ["z"];
  assert.equal(run("finance.voidCharge", { folioId: "fa", lineIds, totalKobo: 53_750, reason: "Wrong bill" }).approvalId, null);
  assert.throws(() => run("finance.voidCharge", { folioId: "fz", lineIds: ["y"], totalKobo: 107_500, reason: "Wrong bill" }), { code: "ON_AN_INVOICE" });
  const { approvalId } = run("finance.askRefund", { folioId: "fa", amountKobo: 450_000, reason: "Leaves" });
  const approve = (personId: string) => atDesk(db, personId).run("approvals.approve", { approvalId });
  assert.throws(() => approve("m"), { code: "SAME_PERSON" }, "the desk had reset this manager's password");
  assert.deepEqual(approve("o"), { status: "approved", note: "" });
  assert.deepEqual(read("finance.bill", { folioId: "fa" }).bill.refunds.map(({ method, amountKobo }: any) => [method, amountKobo]), [["cash", 150_000], ["card", 300_000]]);
  assert.throws(() => db.prepare("DELETE FROM folio_entries").run(), /only added to/);
  db.close();
});

test("check-in arrives in a hotel with guests who have paid, waiting requests and an open day", () => {
  const { db, migrate } = openOlder("0008");
  addRooms(db, { Standard: ["101", "102"] });
  addBookings(db, ["A", "B"]);
  closeRoom(db, { roomId: "102", from: TODAY, until: null, reason: "No water" });
  const next = addNights(TODAY, 1);
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}', set_up_at = 5;
    UPDATE counters SET last = 1 WHERE name = 'receipt';
    UPDATE bookings SET arrival = '${TODAY}', departure = '${next}';
    INSERT INTO room_type_prices VALUES ('Standard', '2000-01-01', 1000000);
    INSERT INTO folios (id, number, booking_id, created_at) VALUES ('fa', 'FO-A', 'A', 7), ('fb', 'FO-B', 'B', 7);
    INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, occupies, charge) VALUES ('A', '${TODAY}', 'Standard', '101', 1000000, 1, 'planned'), ('B', '${TODAY}', 'Standard', NULL, 1000000, 0, 'dropped');
    INSERT INTO booking_extras VALUES ('A', 0, 'Breakfast', 450000, 'night', NULL, 'planned');
    INSERT INTO documents VALUES ('r', 'receipt', 1, 'RCT-00001', 'fa', 1075000, '{}', '${TODAY}', 7, 'test');
    INSERT INTO payments VALUES ('p1', 1075000, 'cash', '', '${TODAY}', 7, 'test', 'r');
    INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, created_at, created_by) VALUES ('a1', 'p1', 'fa', 1075000, 7, 'test');
    INSERT INTO approvals (id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by)
      VALUES ('q', 'AP-1', 'Refund', 'finance.askRefund', '{}', 'fa', 'Front Desk', 'fa', 1, '', '', 7, 'test');`);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('number_gaps', 'schema_migrations')").pluck().all() as string[];
  const kept = () => tables.map((table) => rowsOf(db, table));
  const before = kept();

  migrate();
  kept().forEach((rows, i) => assert.deepEqual(rows.map((row, j) => ({ ...row, ...before[i]![j] })), rows, `${tables[i]}: what was there is unchanged`));
  assert.deepEqual(kept().map(({ length }) => length), before.map(({ length }) => length));
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  openHotelKey(db, tempDir());
  vi.useFakeTimers({ toFake: ["Date"], now: timeOn(TODAY, "15:00") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { run, read } = atDesk(db, "test");
  const total = Math.round(1_000_000 * 1.075) + Math.round(450_000 * 1.075);
  run("frontOffice.checkIn", {
    bookingId: "A", version: 1, guest: { name: "Test", phone: "0803 123 4567" }, adults: 1, roomId: "101", totalKobo: total,
    idCard: { type: "NIN", number: "70123456789", isSeen: true }, signature: "paper", payments: [{ amountKobo: total - 1_075_000, method: "cash" }],
  });
  vi.setSystemTime(timeOn(next, "05:00"));
  assert.deepEqual(run("frontOffice.checkOut", { bookingId: "A" }), { owedBackKobo: 0, openLaundry: [] });
  assert.equal(read("finance.bill", { folioId: "fa" }).bill.totalKobo, total);
  assert.deepEqual(read("frontOffice.rooms", {}).items.map(({ number, state }: any) => [number, state]), [["101", "dirty"], ["102", "closed"]]);
  db.close();
});

test("the days of the hotel arrive, and a day that was open before can be closed", () => {
  const { db, migrate } = openOlder("0009");
  addRooms(db, { Standard: ["101", "102"] });
  addBookings(db, ["A", "B"]);
  const next = addNights(TODAY, 1);
  closeRoom(db, { roomId: "102", from: TODAY, until: TODAY, reason: "No water" });
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}', set_up_at = 5;
    UPDATE counters SET last = 1 WHERE name = 'receipt';
    UPDATE bookings SET arrival = '${TODAY}', departure = '${addNights(TODAY, 2)}', status = 'in house' WHERE id = 'A';
    UPDATE bookings SET status = 'cancelled' WHERE id = 'B';
    INSERT INTO folios (id, number, booking_id, created_at) VALUES ('fa', 'FO-A', 'A', 7), ('fb', 'FO-B', 'B', 7);
    INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, occupies, charge)
      VALUES ('A', '${TODAY}', 'Standard', '101', 1000000, 1, 'planned'), ('A', '${next}', 'Standard', '101', 1000000, 1, 'planned');
    INSERT INTO documents VALUES ('r', 'receipt', 1, 'RCT-00001', 'fa', 2150000, '{}', '${TODAY}', 7, 'test');
    INSERT INTO payments VALUES ('p', 2150000, 'cash', '', '${TODAY}', 7, 'test', 'r');
    INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, created_at, created_by)
      VALUES ('a', 'p', 'fb', 2150000, 7, 'test'), ('b', 'p', 'fb', -2150000, 8, 'test'), ('c', 'p', 'fa', 2150000, 8, 'test');`);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('number_gaps', 'schema_migrations')").pluck().all() as string[];
  const kept = () => tables.map((table) => rowsOf(db, table));
  const before = kept();

  migrate();
  const dated = (row: object, table: string) => (table === "payment_allocations" ? { ...row, business_date: TODAY } : row);
  kept().forEach((rows, i) => assert.deepEqual(rows, before[i]!.map((row, j) => ({ ...rows[j], ...dated(row, tables[i]!) })), `${tables[i]}: what was there is unchanged`));
  assert.deepEqual(db.pragma("foreign_key_check"), []);

  vi.useFakeTimers({ toFake: ["Date"], now: timeOn(next, "01:00") });
  onTestFinished(() => { vi.useRealTimers(); });
  const { run, read } = atDesk(db, "test");
  run("finance.closeDay", { day: TODAY });
  const { bill } = read("finance.bill", { folioId: "fa" });
  assert.deepEqual(bill.lines.filter(({ kind }: any) => kind === "room").map(({ charge }: any) => charge), ["posted", "planned"]);
  assert.deepEqual(db.prepare("SELECT part, account, debit_kobo - credit_kobo AS kobo FROM journal_lines ORDER BY part, account").all(), [
    { part: "charges", account: "guestLedger", kobo: 1_075_000 }, { part: "charges", account: "rooms", kobo: -1_000_000 },
    { part: "charges", account: "vat", kobo: -75_000 }, { part: "payments", account: "cash", kobo: 2_150_000 },
    { part: "payments", account: "guestLedger", kobo: -2_150_000 },
  ]);
  db.close();
});

test("finance arrives in a hotel with closed days, a discount, a refund and an invoice that is partly paid", () => {
  const { db, migrate } = openOlder("0012");
  addRooms(db, { Standard: ["101"] });
  addBookings(db, ["A", "B"]);
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}', set_up_at = 5;
    UPDATE counters SET last = 1 WHERE name IN ('receipt', 'invoice', 'refund', 'account');
    INSERT INTO number_series (letters, begun_at, last_receipt, last_invoice, reason) VALUES ('K7QX', 5, 'RCT-00009', NULL, 'Went back');
    INSERT INTO accounts (id, number, name, name_key, contact, address, tin, credit_limit_kobo, created_at, created_by, updated_at) VALUES ('Z', 'CL-001', 'Zuma', 'zuma', 'Desk', '', '', 100000000, 0, 'test', 0);
    INSERT INTO folios (id, number, booking_id, account_id, created_at) VALUES ('fa', 'FO-A', 'A', NULL, 7), ('fz', 'FO-A-2', 'A', 'Z', 8);
    INSERT INTO documents VALUES ('r', 'receipt', 1, 'RCT-00001', 'fz', 50000, '{"to":{"name":"Zuma"}}', '${TODAY}', 7, 'test'), ('i', 'invoice', 1, 'INV-00001', 'fz', 96750, '{"to":{"name":"Zuma"}}', '${TODAY}', 7, 'test');
    INSERT INTO payments VALUES ('p', 50000, 'cash', '', '${TODAY}', 7, 'test', 'r');
    INSERT INTO approvals (id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by, status, decided_at)
      VALUES ('q', 'APR-001', 'refund', 'finance.askRefund', '{}', 'fz', 'finance', 'fz', 20000, '', '', 7, 'test', 'replaced', 8);
    INSERT INTO refunds (id, number, approval_id, folio_id, amount_kobo, method, created_at) VALUES ('b', 'RF-001', 'q', 'fz', 20000, 'cash', 8);
    INSERT INTO payment_allocations (id, payment_id, folio_id, amount_kobo, business_date, created_at, created_by, refund_id)
      VALUES ('a', 'p', 'fz', 50000, '${TODAY}', 7, 'test', NULL), ('c', 'p', 'fz', -20000, '${TODAY}', 8, 'test', 'b');
    INSERT INTO folio_entries (id, folio_id, booking_id, kind, category, description, quantity, of_entry_id, amount_kobo, business_date, created_at, created_by) VALUES
      ('w', 'fz', 'A', 'charge', 'Bar', 'Wine', 1, NULL, 100000, '${TODAY}', 7, 'test'), ('v', 'fz', 'A', 'vat', 'Bar', 'Wine', 1, 'w', 7500, '${TODAY}', 7, 'test'),
      ('d', 'fz', 'A', 'discount', '', 'Off', 1, NULL, -10000, '${TODAY}', 7, 'test'), ('dv', 'fz', 'A', 'vat', '', 'Off', 1, 'd', -750, '${TODAY}', 7, 'test');
    INSERT INTO reductions VALUES ('d', 10750, 'Loyal', NULL);
    INSERT INTO invoice_entries VALUES ('w', 'i'), ('d', 'i');
    BEGIN;
    INSERT INTO journal_lines VALUES ('${TODAY}', 'payments', 'cash', 50000, 0), ('${TODAY}', 'payments', 'companies', 0, 50000);
    INSERT INTO business_days VALUES ('${TODAY}', 9, 'test', 0, 1, 1, 66750);
    COMMIT;
    UPDATE hotel SET business_date = '${addNights(TODAY, 1)}';`);
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name <> 'schema_migrations'").pluck().all() as string[];
  const kept = () => tables.map((table) => rowsOf(db, table));
  const before = kept();

  migrate();
  kept().forEach((rows, i) => {
    assert.equal(rows.length, before[i]!.length, tables[i]);
    for (const old of before[i]!) assert.ok(rows.some((row) => isDeepStrictEqual({ ...row, ...old }, row)), `${tables[i]}: what was there is unchanged`);
  });
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const { run, read } = atDesk(db, "test");
  const [invoice] = read("finance.invoices", {}).items;
  assert.deepEqual([invoice.dueOn, invoice.settledKobo, invoice.dueKobo], [TODAY, 30_000, 66_750], "an old invoice says no day, so it was due at once");
  assert.equal(read("finance.accounts", {}).items[0].termsDays, 30);
  const { creditNoteNumber } = run("finance.creditInvoice", { invoiceId: "i", lineIds: ["w", "d"], totalKobo: 96_750, reason: "Wrong name" });
  assert.equal(creditNoteNumber, "CN-K7QX-00001");
  for (const sql of ["DELETE FROM payments", "UPDATE documents SET n = 2", "DELETE FROM folio_entries", "DELETE FROM invoice_entries"]) assert.throws(() => db.prepare(sql).run(), /only added to/, sql);
  assert.throws(() => db.prepare("INSERT INTO payments SELECT 'x', 1, 'cash', '', business_date, 0, created_by, receipt_id, NULL FROM payments").run(), /that day is closed/);
  assert.throws(() => db.prepare("INSERT INTO documents SELECT 'x', kind, 2, 'INV-X', folio_id, NULL, NULL, 1, '{}', business_date, 0, created_by FROM documents WHERE id = 'i'").run(), /that day is closed/);
  db.close();
});

test("housekeeping arrives in a hotel with approvals, a refund that hangs on one, and rooms in every state", () => {
  const { db, migrate } = openOlder("0013");
  addRooms(db, { Standard: ["101", "102", "103"] });
  addBookings(db, ["A"]);
  db.exec(`
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('m', 'Manager', '', 'Management', 'Manager', 0, 0);
    INSERT INTO folios (id, number, booking_id, created_at) VALUES ('fa', 'FO-A', 'A', 7);
    INSERT INTO room_cleaning (room_id, state, version, changed_at, changed_by) VALUES ('101', 'clean', 4, 5, 'test'), ('102', 'dirty', 2, 5, 'test'), ('103', 'cleaning', 3, 5, 'test');`);
  const ask = db.prepare(`INSERT INTO approvals (id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by, status, decided_at, decided_by)
    VALUES (@id, 'APR-' || @id, 'refund', 'finance.askRefund', '{}', @id, 'finance', 'fa', 20000, '', 'Why', 7, 'test', @status, @at, @by)`);
  for (const status of ["waiting", "approved", "declined", "too late", "replaced"]) ask.run({ id: status, status, at: status === "waiting" ? null : 8, by: ["waiting", "replaced"].includes(status) ? null : "m" });
  db.exec("INSERT INTO refunds (id, number, approval_id, folio_id, amount_kobo, method, created_at) VALUES ('b', 'RF-001', 'approved', 'fa', 20000, 'cash', 8)");
  const before = ["approvals", "refunds"].map((table) => rowsOf(db, table));

  migrate();
  assert.deepEqual(["approvals", "refunds"].map((table) => rowsOf(db, table)), before);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.throws(() => db.prepare("UPDATE approvals SET amount_kobo = 1 WHERE id = 'waiting'").run(), /never changes/);
  assert.throws(() => db.prepare("UPDATE approvals SET note = 'x' WHERE id = 'approved'").run(), /decided once/);
  assert.throws(() => db.prepare("DELETE FROM approvals").run(), /only added to/);
  assert.throws(() => ask.run({ id: "waiting", status: "waiting", at: null, by: null }), /UNIQUE/);
  assert.throws(() => db.prepare("INSERT INTO approvals (id, number, kind, command, input, subject, detail, reason, asked_at, asked_by) VALUES ('n', 'n', 'refund', 'c', '{}', 's', '', '', 7, 'test')").run(), /CHECK/, "money needs a bill and an amount");
  const inspect = (personId: string, number: string, version: number) => atDesk(db, personId).run("housekeeping.inspectRoom", { roomId: number, version, failed: [] });
  assert.throws(() => inspect("test", "101", 4), { code: "OWN_WORK" }, "who said that it was clean");
  assert.equal(inspect("m", "101", 4).isPassed, true);
  assert.equal(atDesk(db, "m").run("housekeeping.finishCleaning", { roomId: "103", version: 3 }).version, 4);
  db.close();
});

test("guest requests arrive in a hotel that has worked with everything up to housekeeping", () => {
  const { db, migrate } = openOlder("0014");
  addRooms(db, { Standard: ["101", "102", "103"] });
  addBookings(db, ["A", "B"]);
  openHotelKey(db, tempDir());
  vi.useFakeTimers({ toFake: ["Date"], now: timeOn(TODAY, "15:00") });
  onTestFinished(() => { vi.useRealTimers(); });
  const until = addNights(TODAY, 3);
  db.exec(`
    UPDATE hotel SET business_date = '${TODAY}', set_up_at = 5;
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('m', 'Manager', '', 'Management', 'Manager', 0, 0), ('c', 'Cleaner', '', 'Housekeeping', 'Staff', 0, 0);
    INSERT INTO room_type_prices VALUES ('Standard', '2000-01-01', 1000000);
    INSERT INTO folios (id, number, booking_id, created_at) VALUES ('fa', 'FO-A', 'A', 7), ('fb', 'FO-B', 'B', 7);
    UPDATE bookings SET arrival = '${TODAY}', departure = '${until}';
    INSERT INTO room_nights (booking_id, night, room_type_id, room_id, rate_kobo, occupies, charge) VALUES ('A', '${TODAY}', 'Standard', '101', 1000000, 1, 'planned'), ('B', '${TODAY}', 'Standard', '102', 1000000, 1, 'planned');`);
  // The program as it is now works on the older tables, as long as nobody checks out or asks for anything.
  const [desk, cleaner, manager] = [atDesk(db, "test"), atDesk(db, "c", "HK"), atDesk(db, "m")];
  for (const [bookingId, roomId] of [["A", "101"], ["B", "102"]] as const) {
    desk.run("frontOffice.checkIn", {
      bookingId, version: 1, guest: { name: "Test", phone: "0803 123 4567" }, adults: 1, roomId, totalKobo: 1_075_000,
      idCard: { type: "NIN", number: "70123456789", isSeen: true }, signature: "paper", payments: [{ amountKobo: 1_075_000, method: "cash" }],
    });
  }
  desk.run("finance.postCharge", { folioId: "fa", category: "Laundry", description: "Shirts", unitKobo: 200_000, totalKobo: 215_000 });
  const versionOf = (number: string) => desk.read("housekeeping.rooms", {}).items.find((each: any) => each.number === number).version;
  for (const name of ["cleanAgain", "startCleaning", "finishCleaning"]) cleaner.run(`housekeeping.${name}`, { roomId: "103", version: versionOf("103") });
  manager.run("housekeeping.inspectRoom", { roomId: "103", version: versionOf("103"), failed: [] });
  cleaner.run("housekeeping.setDoNotDisturb", { roomId: "102", isOn: true, reason: "The guest told me at the door" });
  cleaner.run("housekeeping.askToEnter", { roomId: "102", why: "no answer", reason: "Knocked three times, no answer." });
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT IN ('schema_migrations', 'number_gaps')").pluck().all() as string[];
  const kept = () => Object.fromEntries(tables.map((table) => [table, rowsOf(db, table)]));
  const before = kept();
  for (const table of ["door_keys", "payments", "inspections", "do_not_disturb", "approvals", "room_entries", "folio_entries"]) assert.ok(before[table]!.length > 0, `${table} has rows`);

  migrate();
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  desk.run("guestRequests.addRequest", { bookingId: "A", kind: "wake-up", time: "18:00" });
  const { number } = desk.run("guestRequests.addRequest", { bookingId: "B", kind: "towels" });
  cleaner.run("housekeeping.logFoundItem", { description: "Scarf", category: "clothing", roomId: "102", storage: "Shelf" });
  const [item] = desk.read("housekeeping.foundItems", {}).items;
  assert.deepEqual([number, item.number, item.bookingId], ["GR-002", "LF-0001", "B"]);
  assert.deepEqual([desk.read("settings.hotel", {}).laundry, desk.read("guestRequests.openRequests", {}).items.length], [{ prices: [] }, 2]);
  assert.equal(cleaner.read("housekeeping.entries", {}).items.length, 1);
  db.close();
});
