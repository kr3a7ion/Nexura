import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pino } from "pino";
import { test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { runMigrations } from "../src/kernel/migrate.ts";
import { readHotel } from "../src/modules/settings/public.ts";
import { tempDir } from "./tempDir.ts";

const SHIPPED = path.join(import.meta.dirname, "..", "src", "migrations");

test("the tables for rooms arrive in a hotel that already has people and settings, and touch neither", () => {
  const dir = tempDir();
  const older = path.join(dir, "older");
  fs.mkdirSync(older);
  for (const file of fs.readdirSync(SHIPPED)) if (file < "0003") fs.copyFileSync(path.join(SHIPPED, file), path.join(older, file));
  const db = openDatabase(path.join(dir, "hotel.db"));
  const migrate = (migrationsDir: string) => runMigrations(db, { migrationsDir, backupDir: path.join(dir, "backups"), log: pino({ level: "silent" }) });
  migrate(older);
  db.exec(`
    UPDATE hotel SET name = 'Palm View Lodge', version = 7, set_up_at = 5;
    UPDATE departments SET is_on = 0 WHERE id = 'fleet';
    INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('p', 'Olu Ade', 'Manager', 'Management', 'Manager', 1, 1);
    INSERT INTO users (person_id, username, password_hash, must_change, role) VALUES ('p', 'olu.ade', 'hash', 0, 'MGT');
    INSERT INTO sessions (id, token_hash, person_id, created_at, expires_at) VALUES ('s', 't', 'p', 1, 2);
    INSERT INTO role_closed_screens (role, screen) VALUES ('FD', 'rate-management');`);
  const kept = () => ["departments", "staff", "users", "sessions", "role_closed_screens"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = kept();

  migrate(SHIPPED);
  assert.deepEqual(kept(), before);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  const { name, version, setUpAt, businessDate, departmentsOn, bookingPolicy, extras } = readHotel(db);
  assert.deepEqual([name, version, setUpAt, businessDate, extras], ["Palm View Lodge", 7, 5, null, []]);
  assert.ok(!departmentsOn.includes("fleet"));
  assert.equal(bookingPolicy.depositNights, 1, "what the hotel never set has its starting value");
  db.close();
});
