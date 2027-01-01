// A new hotel's database, made once for the whole run. Every test server and test database starts from a copy, because each
// migration waits for the disk. The tests of migrations, upgrades and the first start of the real program run them for real.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pino } from "pino";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import { MIGRATIONS, runMigrations } from "../src/kernel/migrate.ts";
import { openQuickly } from "./smallHotel.ts";

const READY = "HMS_TEST_READY_HOTEL";

/** Vitest runs this before the first test file, and what it returns after the last one. */
export default function makeReady() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hms-ready-"));
  const db = openQuickly(databaseIn(dir));
  runMigrations(db, { migrationsDir: MIGRATIONS, backupDir: dir, log: pino({ level: "silent" }) });
  db.close();
  process.env[READY] = databaseIn(dir);
  return () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Puts a new hotel in a folder that is still empty. It has an id of its own, as every hotel has. */
export function putReadyHotel(dataDir: string): void {
  if (fs.readdirSync(dataDir).length > 0) return;
  fs.copyFileSync(process.env[READY]!, databaseIn(dataDir));
  // Only this connection is quick. The server that opens it next waits for the disk again.
  const db = openQuickly(databaseIn(dataDir));
  db.prepare("UPDATE hotel SET id = ?, updated_at = ?").run(crypto.randomBytes(16).toString("hex"), Date.now());
  db.close();
}
