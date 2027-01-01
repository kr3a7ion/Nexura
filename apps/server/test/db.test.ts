import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { tempDir } from "./tempDir.ts";

const FULL = 2;
const synchronous = (db: Db) => db.pragma("synchronous", { simple: true });

test("every connection saves in full: when new, after writing and after reopening", () => {
  const file = path.join(tempDir(), "hotel.db");

  const first = openDatabase(file);
  assert.equal(synchronous(first), FULL, "new file");
  first.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);");
  assert.equal(synchronous(first), FULL, "after writing");

  const second = openDatabase(file);
  assert.equal(synchronous(second), FULL, "a second connection beside the first");
  second.exec("INSERT INTO t VALUES (2)");
  assert.equal(synchronous(second), FULL, "the second connection after writing");
  first.close();
  second.close();

  const reopened = openDatabase(file);
  assert.equal(synchronous(reopened), FULL, "after reopening");
  reopened.exec("INSERT INTO t VALUES (3)");
  assert.equal(synchronous(reopened), FULL, "after reopening and writing");
  assert.equal(reopened.pragma("journal_mode", { simple: true }), "wal");
  assert.equal(reopened.pragma("foreign_keys", { simple: true }), 1);
  reopened.close();
});

function openWithTable(): { db: Db; count: () => unknown } {
  const db = openDatabase(path.join(tempDir(), "hotel.db"));
  db.exec("CREATE TABLE t (n INTEGER)");
  return { db, count: () => db.prepare("SELECT count(*) FROM t").pluck().get() };
}

test("a transaction returns its result and keeps all its writes", () => {
  const { db, count } = openWithTable();
  const result = immediateTransaction(db, () => {
    db.exec("INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);");
    return "done";
  });
  assert.equal(result, "done");
  assert.equal(count(), 2);
  db.close();
});

test("a transaction that fails keeps nothing", () => {
  const { db, count } = openWithTable();
  assert.throws(() => immediateTransaction(db, () => {
    db.exec("INSERT INTO t VALUES (1)");
    throw new Error("no");
  }), /no/);
  assert.equal(count(), 0);
  db.close();
});

test("a transaction inside another undoes only its own writes", () => {
  const { db, count } = openWithTable();
  immediateTransaction(db, () => {
    db.exec("INSERT INTO t VALUES (1)");
    assert.throws(() => immediateTransaction(db, () => {
      db.exec("INSERT INTO t VALUES (2)");
      throw new Error("no");
    }));
  });
  assert.equal(count(), 1);
  db.close();
});

test("the write lock is taken before the first read", () => {
  const { db } = openWithTable();
  const other = openDatabase(db.name);
  other.pragma("busy_timeout = 0");
  immediateTransaction(db, () => {
    assert.throws(() => other.exec("INSERT INTO t VALUES (1)"), /locked/);
  });
  other.exec("INSERT INTO t VALUES (1)");
  other.close();
  db.close();
});

test("async work is refused, because it would run outside the transaction", () => {
  const { db, count } = openWithTable();
  assert.throws(() => immediateTransaction(db, async () => { db.exec("INSERT INTO t VALUES (1)"); }), /promise/);
  assert.equal(count(), 0);
  db.close();
});

test("what is deleted is gone from the file, and not only from the tables", () => {
  const file = path.join(tempDir(), "hotel.db");
  const db = openDatabase(file);
  db.exec("CREATE TABLE cards (text TEXT); INSERT INTO cards VALUES ('a guest who left'), ('a guest who stays')");
  db.exec("DELETE FROM cards WHERE text = 'a guest who left'");
  db.close();
  const onDisk = fs.readFileSync(file, "latin1");
  assert.deepEqual([onDisk.includes("a guest who stays"), onDisk.includes("a guest who left")], [true, false]);
});
