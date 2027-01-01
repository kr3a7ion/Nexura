import assert from "node:assert/strict";
import path from "node:path";
import { pino } from "pino";
import { beforeEach, test } from "vitest";
import { startWorker, type JobHandlers } from "../src/jobs/worker.ts";
import { addJob } from "../src/jobs/queue.ts";
import { tidy } from "../src/jobs/tidy.ts";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { tempDir } from "./tempDir.ts";
import { testParts } from "./testParts.ts";
import { countRows, send, startTestServer } from "./testServer.ts";

const MINUTE = 60_000;
const log = pino({ level: "silent" });
let file: string;
let db: Db;
let now: number;

beforeEach(async () => {
  const dataDir = tempDir();
  await (await startTestServer(dataDir, { ...testParts, jobs: {} })).stop();
  file = path.join(dataDir, "hotel.db");
  db = openDatabase(file);
  db.exec("DELETE FROM jobs");
  now = 1_000_000;
});

const work = (jobs: JobHandlers) => startWorker({ db, log, jobs, save: () => {}, now: () => now });

test("a job runs once, with its data", async () => {
  const seen: unknown[] = [];
  addJob(db, "print", { bill: "FO-1" }, now);
  const worker = work({ print: { run: async (data) => { seen.push(data); } } });
  await worker.wake();
  await worker.wake();
  assert.deepEqual(seen, [{ bill: "FO-1" }]);
  assert.equal(countRows(db, "jobs"), 0);
  await worker.stop();
  db.close();
});

test("a repeating job that is also asked for runs for that once, and then repeats as before", async () => {
  const seen: unknown[] = [];
  const copy = { everyMs: MINUTE, run: async (data: unknown) => { seen.push(data); } };
  const worker = work({ copy });
  await worker.wake();
  now += 1000;
  addJob(db, "copy", { askedBy: "p" }, now);
  await worker.wake();
  await worker.wake();
  assert.deepEqual(seen, [{}, { askedBy: "p" }]);
  assert.equal(countRows(db, "jobs"), 1);
  now += MINUTE;
  await worker.wake();
  assert.deepEqual(seen.slice(2), [{}]);
  // Asked for while the repeating one is due too: the one that is left forgets who asked.
  addJob(db, "copy", { askedBy: "p" }, now);
  db.prepare("UPDATE jobs SET run_at = ?").run(now);
  await worker.wake();
  now += MINUTE;
  await worker.wake();
  assert.deepEqual(seen.at(-1), {});
  assert.equal(countRows(db, "jobs"), 1);
  await worker.stop();
  db.close();
});

test("a job that fails is tried again, slower each time, and also after a restart", async () => {
  let tries = 0;
  const lock = { run: async () => { if (++tries < 4) throw new Error("no internet"); } };
  addJob(db, "lock", {}, now);
  let worker = work({ lock });
  await worker.wake();
  assert.equal(tries, 1);
  now += 4_000;
  await worker.wake();
  assert.equal(tries, 1, "not before five seconds");
  now += 1_000;
  await worker.wake();
  assert.equal(tries, 2);

  await worker.stop();
  db.close();
  db = openDatabase(file);
  worker = work({ lock });
  now += 9_000;
  await worker.wake();
  assert.equal(tries, 2, "the wait doubled, and the restart did not forget it");
  now += 1_000;
  await worker.wake();
  assert.equal(tries, 3);
  now += 20_000;
  await worker.wake();
  assert.equal(tries, 4);
  assert.equal(countRows(db, "jobs"), 0);
  await worker.stop();
  db.close();
});

test("the wait never grows past fifteen minutes", async () => {
  addJob(db, "lock", {}, now);
  const worker = work({ lock: { run: async () => { throw new Error("no"); } } });
  for (let i = 0; i < 30; i++) {
    await worker.wake();
    const runAt = db.prepare("SELECT run_at FROM jobs").pluck().get() as number;
    assert.ok(runAt - now <= 15 * MINUTE);
    now = runAt;
  }
  await worker.stop();
  db.close();
});

test("a job table that cannot be read does not stop the server", async () => {
  addJob(db, "print", {}, now);
  const worker = work({ print: { run: async () => { db.exec("DROP TABLE jobs"); } } });
  await assert.doesNotReject(worker.wake());
  await worker.stop();
  db.close();
});

test("a job cut off half way runs again after the restart", async () => {
  addJob(db, "slow", {}, now);
  const worker = work({ slow: { run: () => new Promise(() => {}) } });
  void worker.wake();
  await worker.stop(10);
  db.close();

  db = openDatabase(file);
  let ran = false;
  const next = work({ slow: { run: async () => { ran = true; } } });
  await next.wake();
  assert.ok(ran);
  await next.stop();
  db.close();
});

test("one slow kind of job does not hold up another", async () => {
  let printed = false;
  addJob(db, "slow", {}, now);
  addJob(db, "print", {}, now);
  const worker = work({
    slow: { run: () => new Promise(() => {}) },
    print: { run: async () => { printed = true; } },
  });
  void worker.wake();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(printed);
  await worker.stop(10);
  db.close();
});

test("a repeating job is queued once, however often the server starts, and runs on time", async () => {
  let runs = 0;
  const jobs = { check: { run: async () => { runs++; }, everyMs: 60 * MINUTE } };
  for (let start = 0; start < 3; start++) await work(jobs).stop();
  const worker = work(jobs);
  assert.equal(countRows(db, "jobs"), 1);
  await worker.wake();
  await worker.wake();
  assert.equal(runs, 1);
  now += 60 * MINUTE;
  await worker.wake();
  assert.equal(runs, 2);
  await worker.stop();
  db.close();
});

test("a job added by a command runs after the command is saved, and not when it failed", async () => {
  const seen: any[] = [];
  const jobs: JobHandlers = {
    "test.job": { run: async (data, { db }) => { seen.push([data, countRows(db, "events")]); } },
  };
  const server = await startTestServer(tempDir(), { ...testParts, jobs });
  await send(server, "test.failAfterWriting", { refuse: false });
  await send(server, "test.giveCode", { password: "x", note: "n" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(seen, [[{ note: "n", password: "[secret]", code: "[secret]" }, 1]]);
  db.close();
});

test("tidying removes events after 48 hours and saved answers after 7 days", async () => {
  const hour = 60 * MINUTE;
  now = 1_000 * hour;
  const event = db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES ('e', 't', 'r', ?, 1, ?)");
  const key = db.prepare("INSERT INTO idempotency_keys (key, request_hash, answer, has_secret, at) VALUES (?, 'h', '{}', 0, ?)");
  event.run("old", now - 49 * hour);
  event.run("new", now - 47 * hour);
  key.run("old", now - 169 * hour);
  key.run("new", now - 167 * hour);
  await tidy.run({}, { save: () => {}, db, now });
  assert.deepEqual(db.prepare("SELECT record_id FROM events").pluck().all(), ["new"]);
  assert.deepEqual(db.prepare("SELECT key FROM idempotency_keys").pluck().all(), ["new"]);
  db.close();
});
