import assert from "node:assert/strict";
import path from "node:path";
import { pino } from "pino";
import { beforeEach, test } from "vitest";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { findBrokenLine } from "../src/runner/audit.ts";
import { tempDir } from "./tempDir.ts";
import { setName, startTestServer } from "./testServer.ts";

let db: Db;
let dataDir: string;

beforeEach(async () => {
  dataDir = tempDir();
  const server = await startTestServer(dataDir);
  for (let version = 1; version <= 5; version++) await setName(server, version, `Name ${version}`);
  await server.stop();
  db = openDatabase(path.join(dataDir, "hotel.db"));
});

test("an untouched log is whole", () => {
  assert.equal(findBrokenLine(db), null);
  db.close();
});

test("the database itself refuses to change or remove a line", () => {
  assert.throws(() => db.exec("UPDATE audit_log SET person_id = 'x'"), /only added to/);
  assert.throws(() => db.exec("DELETE FROM audit_log"), /only added to/);
  db.close();
});

test("someone who gets past that and edits, removes or moves a line is found out", () => {
  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").pluck().all();
  for (const name of triggers) db.exec(`DROP TRIGGER ${name}`);
  for (const [tampering, line] of [
    ["UPDATE audit_log SET after = '{\"name\":\"Nicer\"}' WHERE n = 3", 3],
    ["UPDATE audit_log SET at = at + 1 WHERE n = 4", 4],
    ["DELETE FROM audit_log WHERE n = 3", 4],
  ] as const) {
    db.exec("SAVEPOINT before");
    db.exec(tampering);
    assert.equal(findBrokenLine(db), line, tampering);
    db.exec("ROLLBACK TO before");
  }
  db.close();
});

test("the server says so in its log when it starts, and works all the same", async () => {
  db.exec("DROP TRIGGER audit_log_no_update; UPDATE audit_log SET person_id = 'someone else' WHERE n = 2;");
  db.close();
  const lines: string[] = [];
  const server = await startTestServer(dataDir, undefined, pino({ level: "error" }, { write: (line) => { lines.push(line); } }));
  assert.match(lines.join(), /"line":2.*audit log was changed/);
  assert.equal((await setName(server, 6, "Still open")).status, 200);
});
