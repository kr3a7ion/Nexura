import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pino } from "pino";
import { beforeEach, describe, test } from "vitest";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import {
  FutureSchemaError, loadMigrations, MigrationFailedError, MigrationHistoryError, runMigrations, UnknownDatabaseError,
} from "../src/kernel/migrate.ts";
import { tempDir } from "./tempDir.ts";

let root: string;
let migrationsDir: string;
let backupDir: string;

beforeEach(() => {
  root = tempDir();
  migrationsDir = path.join(root, "migrations");
  backupDir = path.join(root, "backups");
  fs.mkdirSync(migrationsDir);
});

function writeMigration(version: number, name: string, sql: string): void {
  fs.writeFileSync(path.join(migrationsDir, `${String(version).padStart(4, "0")}_${name}.sql`), sql);
}

const open = () => openDatabase(path.join(root, "test.db"));
const migrate = (db: Db) => runMigrations(db, { migrationsDir, backupDir, log: pino({ level: "silent" }) });

/** Applies what is in the folder, runs the SQL, and closes. */
function prepare(sql = ""): void {
  const db = open();
  migrate(db);
  db.exec(sql);
  db.close();
}

function tables(db: Db): unknown[] {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all();
}

describe("a new database", () => {
  test("gets every migration, and a record of each", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY, name TEXT);");
    writeMigration(2, "add_gadgets", "CREATE TABLE gadgets (id TEXT PRIMARY KEY);");
    const db = open();
    assert.deepEqual(migrate(db), { schemaVersion: 2, applied: [1, 2], snapshot: null });

    const rows = db.prepare("SELECT version, name, checksum, duration_ms FROM schema_migrations ORDER BY version").all() as
      { version: number; name: string; checksum: string; duration_ms: number }[];
    assert.deepEqual(rows.map((row) => [row.version, row.name]), [[1, "baseline"], [2, "add_gadgets"]]);
    assert.match(rows[0]!.checksum, /^[0-9a-f]{64}$/);
    assert.equal(typeof rows[0]!.duration_ms, "number");
    assert.deepEqual(tables(db), ["gadgets", "schema_migrations", "widgets"]);
    db.close();
  });

  test("is not copied first, because there is nothing to lose", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    prepare();
    assert.ok(!fs.existsSync(backupDir));
  });
});

describe("an existing database", () => {
  test("made by something else is refused and left alone", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    const db = open();
    db.exec("CREATE TABLE somebody_elses (id TEXT)");
    assert.throws(() => migrate(db), UnknownDatabaseError);
    assert.deepEqual(tables(db), ["somebody_elses"]);
    db.close();
  });

  test("starting again with nothing new changes nothing", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    prepare();
    const db = open();
    assert.deepEqual(migrate(db), { schemaVersion: 1, applied: [], snapshot: null });
    db.close();
  });

  test("newer than this program is refused", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    writeMigration(2, "later", "CREATE TABLE gadgets (id TEXT PRIMARY KEY);");
    prepare();
    fs.unlinkSync(path.join(migrationsDir, "0002_later.sql"));

    const db = open();
    assert.throws(() => migrate(db), (err) =>
      err instanceof FutureSchemaError && err.databaseVersion === 2 && err.programVersion === 1);
    db.close();
  });

  test("is refused when the migrations folder is missing from the program", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    prepare();
    fs.rmSync(migrationsDir, { recursive: true });
    const db = open();
    assert.throws(() => migrate(db), FutureSchemaError);
    db.close();
  });
});

describe("a failure", () => {
  test("leaves the database at the version before, with its data", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY, name TEXT);");
    prepare("INSERT INTO widgets VALUES ('w1', 'precious')");
    // Does real work first, so a runner without transactions would leave a table behind.
    writeMigration(2, "broken", `
      CREATE TABLE gadgets (id TEXT PRIMARY KEY);
      INSERT INTO gadgets VALUES ('g1');
      THIS IS NOT VALID SQL;
    `);

    const db = open();
    assert.throws(() => migrate(db), MigrationFailedError);
    assert.deepEqual(db.prepare("SELECT version FROM schema_migrations").pluck().all(), [1]);
    assert.deepEqual(tables(db), ["schema_migrations", "widgets"]);
    assert.equal(db.prepare("SELECT name FROM widgets").pluck().get(), "precious");
    db.close();
  });

  test("names the copy taken before it, and trying again does not pile up copies", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    prepare("INSERT INTO widgets VALUES ('w1')");
    writeMigration(2, "broken", "THIS IS NOT VALID SQL;");

    for (let attempt = 1; attempt <= 3; attempt++) {
      const db = open();
      assert.throws(() => migrate(db), (err) =>
        err instanceof MigrationFailedError && err.snapshot !== null && fs.existsSync(err.snapshot));
      db.close();
    }
    assert.deepEqual(fs.readdirSync(backupDir), ["before-migration-1-to-2.db"]);
  });

  test("a migration changed after it was applied is refused", () => {
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
    prepare();
    writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY, sneaky TEXT);");
    const db = open();
    assert.throws(() => migrate(db), MigrationHistoryError);
    db.close();
  });
});

describe("the order of migrations", () => {
  beforeEach(() => {
    for (const version of [1, 3, 4]) writeMigration(version, `step_${version}`, `CREATE TABLE t${version} (id TEXT);`);
    prepare();
  });

  test("an applied migration that has gone missing is refused", () => {
    fs.unlinkSync(path.join(migrationsDir, "0003_step_3.sql"));
    const db = open();
    assert.throws(() => migrate(db), (err) => err instanceof MigrationHistoryError && /3 .*missing/.test(err.message));
    db.close();
  });

  test("a new migration numbered below the latest applied one is refused", () => {
    writeMigration(2, "late", "CREATE TABLE t2 (id TEXT);");
    const db = open();
    assert.throws(() => migrate(db), (err) => err instanceof MigrationHistoryError && /2 \(late\).*above 4/.test(err.message));
    assert.ok(!tables(db).includes("t2"));
    db.close();
  });
});

describe("tables that refer to each other", () => {
  beforeEach(() => {
    writeMigration(1, "baseline", `
      CREATE TABLE rooms (id TEXT PRIMARY KEY);
      CREATE TABLE nights (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms (id) ON DELETE CASCADE);
    `);
    prepare("INSERT INTO rooms VALUES ('204'); INSERT INTO nights VALUES ('n1', '204');");
  });

  const rebuildRooms = (copied: string) => `
    CREATE TABLE rooms_new (id TEXT PRIMARY KEY, floor INTEGER);
    INSERT INTO rooms_new (id) SELECT id FROM rooms ${copied};
    DROP TABLE rooms;
    ALTER TABLE rooms_new RENAME TO rooms;
  `;

  test("rebuilding a parent table keeps its children", () => {
    writeMigration(2, "rebuild_rooms", rebuildRooms(""));
    const db = open();
    migrate(db);
    assert.deepEqual(db.prepare("SELECT id, room_id FROM nights").all(), [{ id: "n1", room_id: "204" }]);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1, "references are checked again afterwards");
    db.exec("DELETE FROM rooms");
    assert.equal(db.prepare("SELECT count(*) FROM nights").pluck().get(), 0, "and still cascade");
    db.close();
  });

  test("a migration that leaves a child without its parent is undone", () => {
    writeMigration(2, "lose_a_room", rebuildRooms("WHERE id <> '204'"));
    const db = open();
    assert.throws(() => migrate(db), (err) =>
      err instanceof MigrationFailedError && /nights/.test((err.cause as Error).message));
    assert.deepEqual(db.prepare("SELECT id FROM rooms").pluck().all(), ["204"]);
    assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
    db.close();
  });
});

test("Windows line endings do not count as a change", () => {
  writeMigration(1, "baseline", "CREATE TABLE widgets (\n  id TEXT\n);\n");
  prepare();
  writeMigration(1, "baseline", "CREATE TABLE widgets (\r\n  id TEXT\r\n);\r\n");
  prepare();
});

test("a database with data is copied before it is changed", () => {
  writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY, name TEXT);");
  prepare("INSERT INTO widgets VALUES ('w1', 'precious')");
  writeMigration(2, "add_gadgets", "CREATE TABLE gadgets (id TEXT PRIMARY KEY);");

  const db = open();
  const { snapshot } = migrate(db);
  db.close();

  assert.equal(snapshot, path.join(backupDir, "before-migration-1-to-2.db"));
  const copy = openDatabase(snapshot!);
  assert.equal(copy.prepare("SELECT name FROM widgets").pluck().get(), "precious");
  assert.deepEqual(tables(copy), ["schema_migrations", "widgets"]);
  copy.close();
});

test("an upgrade stops when the copy before it cannot be made", () => {
  writeMigration(1, "baseline", "CREATE TABLE widgets (id TEXT PRIMARY KEY);");
  prepare("INSERT INTO widgets VALUES ('w1')");
  writeMigration(2, "add_gadgets", "CREATE TABLE gadgets (id TEXT PRIMARY KEY);");
  fs.writeFileSync(backupDir, "a file where the folder should be");

  const db = open();
  assert.throws(() => migrate(db), /could not be copied/);
  assert.deepEqual(tables(db), ["schema_migrations", "widgets"]);
  db.close();
});

describe("migration files", () => {
  test("that ship with the program load, and count up from 1", () => {
    const shipped = loadMigrations(path.join(import.meta.dirname, "..", "src", "migrations"));
    assert.ok(shipped.length > 0);
    assert.deepEqual(shipped.map((m) => m.version), shipped.map((_, i) => i + 1));
  });


  test("may not start or end a transaction themselves", () => {
    for (const sql of [
      "COMMIT;",
      "CREATE TABLE a (id TEXT); commit; BEGIN;",
      "CREATE TABLE a (id TEXT);\n-- why\nROLLBACK;",
      "BEGIN IMMEDIATE; CREATE TABLE a (id TEXT);",
      "/* first */ END;",
      "CREATE TABLE a (id TEXT); END TRANSACTION;",
      "SAVEPOINT s;",
      "CREATE TRIGGER t AFTER INSERT ON a BEGIN DELETE FROM b; END; COMMIT;",
    ]) {
      writeMigration(1, "own_transaction", sql);
      assert.throws(() => loadMigrations(migrationsDir), /own transaction/, sql);
    }
  });

  test("may use the same words in triggers, comments, text and names", () => {
    writeMigration(1, "allowed", `
      -- BEGIN here; COMMIT there
      /* ; ROLLBACK; */
      CREATE TABLE a (id TEXT DEFAULT 'x; COMMIT;', "; BEGIN" TEXT, n INTEGER UNIQUE ON CONFLICT ROLLBACK);
      CREATE TRIGGER keep_a BEFORE DELETE ON a
      BEGIN
        UPDATE a SET n = CASE WHEN n > 1 THEN 1 ELSE 2 END;
        SELECT RAISE(ROLLBACK, 'never');
      END;
      CREATE TEMP TRIGGER other AFTER INSERT ON a BEGIN DELETE FROM a WHERE n < 0; END;
    `);
    prepare();
  });

  test("load in order", () => {
    writeMigration(10, "ten", "SELECT 1;");
    writeMigration(9, "nine", "SELECT 1;");
    assert.deepEqual(loadMigrations(migrationsDir).map((m) => m.version), [9, 10]);
  });

  test("a badly named file is refused, not skipped", () => {
    fs.writeFileSync(path.join(migrationsDir, "oops.sql"), "SELECT 1;");
    assert.throws(() => loadMigrations(migrationsDir), /0001_name\.sql/);
  });

  test("two files with one number are refused", () => {
    writeMigration(1, "one", "CREATE TABLE a (id TEXT);");
    writeMigration(1, "two", "CREATE TABLE b (id TEXT);");
    assert.throws(() => loadMigrations(migrationsDir), /same number: 1/);
  });
});
