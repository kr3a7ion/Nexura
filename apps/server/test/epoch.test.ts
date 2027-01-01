import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { nextNumber } from "../src/kernel/numbers.ts";
import { beforeEach, test } from "vitest";
import { tempDir } from "./tempDir.ts";
import { countRows, currentEpoch, hotelRow, setName, startTestServer, type TestServer } from "./testServer.ts";

let dataDir: string;
let server: TestServer;
const database = () => path.join(dataDir, "hotel.db");
const mark = () => path.join(dataDir, "last-saved.mark");

beforeEach(async () => {
  dataDir = tempDir();
  server = await startTestServer(dataDir);
});

/** Stops the server, changes its files, and starts it again. */
async function restartAfter(change: () => void): Promise<void> {
  await server.stop();
  change();
  server = await startTestServer(dataDir);
}

/** Copies the database now, and returns how to put that copy back. */
async function copyDatabase(): Promise<() => void> {
  const copy = path.join(tempDir(), "copy.db");
  server.db.prepare("VACUUM INTO ?").run(copy);
  return () => {
    for (const suffix of ["-wal", "-shm"]) fs.rmSync(database() + suffix, { force: true });
    fs.copyFileSync(copy, database());
  };
}

test("a normal restart keeps the epoch and what waits for central", async () => {
  await setName(server, 1, "One");
  const epoch = currentEpoch(server.db);
  await restartAfter(() => {});
  assert.equal(currentEpoch(server.db), epoch);
  assert.equal(countRows(server.db, "outbox"), 1);
});

test.each([
  ["with the mark beside it", () => {}],
  ["with the mark missing", () => fs.rmSync(mark())],
  ["with the mark damaged", () => fs.writeFileSync(mark(), "x".repeat(118))],
])("an older copy of the database, %s, gets a new epoch, screens reload, and an old press is not run again", async (_, damage) => {
  await setName(server, 1, "Before the copy");
  const putBack = await copyDatabase();
  assert.equal((await setName(server, 2, "Lost", { key: "lost-press" })).status, 200);
  const oldEpoch = currentEpoch(server.db);
  await restartAfter(() => { putBack(); damage(); });

  assert.notEqual(currentEpoch(server.db), oldEpoch);
  assert.deepEqual(hotelRow(server.db), { name: "Before the copy", version: 2 });

  // The desk never saw the answer to its press, so it sends it again.
  const again = await setName(server, 2, "Lost", { key: "lost-press", epoch: oldEpoch });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "SERVER_RESTORED");
  assert.deepEqual(hotelRow(server.db), { name: "Before the copy", version: 2 });

  const headers = { "x-test-person": "manager", "last-event-id": `${oldEpoch}:1` };
  const stream = await fetch(`${server.url}/v1/live`, { headers });
  const { value } = await stream.body!.getReader().read();
  assert.match(new TextDecoder().decode(value), /^id: .*\nevent: reload\n/);
  assert.equal(countRows(server.db, "outbox"), 0, "central gets everything again instead");

  const last = server.db.prepare("SELECT command FROM audit_log ORDER BY n DESC LIMIT 1").pluck().get();
  assert.equal(last, "server.newEpoch");
});

test("a copy that went on by itself is noticed, although it has the same epoch and as many lines", async () => {
  await server.stop();
  const elsewhere = path.join(tempDir(), "copied");
  fs.cpSync(dataDir, elsewhere, { recursive: true });

  const copy = await startTestServer(elsewhere);
  await setName(copy, 1, "There");
  await copy.stop();
  server = await startTestServer(dataDir);
  await setName(server, 1, "Here");
  const epoch = currentEpoch(server.db);

  await restartAfter(() => fs.copyFileSync(path.join(elsewhere, "hotel.db"), database()));
  assert.equal(hotelRow(server.db).name, "There");
  assert.notEqual(currentEpoch(server.db), epoch);
});

test("putting the first database back after that is noticed too", async () => {
  const putBack = await copyDatabase();
  await setName(server, 1, "One");
  const newest = await copyDatabase();
  const first = currentEpoch(server.db);
  await restartAfter(putBack);
  const second = currentEpoch(server.db);
  await restartAfter(newest);
  assert.ok(![first, second].includes(currentEpoch(server.db)));
});

test("without its mark, or with a damaged one, the database counts as restored, but only once", async () => {
  for (const damage of [
    () => fs.rmSync(mark()),
    () => fs.writeFileSync(mark(), "\0\0\0"),
    () => fs.appendFileSync(mark(), "more than there should be"),
  ]) {
    const epoch = currentEpoch(server.db);
    await restartAfter(damage);
    const next = currentEpoch(server.db);
    assert.notEqual(next, epoch);
    await restartAfter(() => {});
    assert.equal(currentEpoch(server.db), next);
  }
});

test("the program killed between saving and marking keeps its epoch", async () => {
  await setName(server, 1, "One");
  const older = fs.readFileSync(mark());
  await setName(server, 2, "Two");
  const epoch = currentEpoch(server.db);
  await restartAfter(() => fs.writeFileSync(mark(), older));
  assert.equal(currentEpoch(server.db), epoch);
});

test("a copy that someone put back by hand begins a new series of numbers too, and a new server does not", async () => {
  assert.equal(nextNumber(server.db, "receipt").text, "00001");
  const putBack = await copyDatabase();
  await setName(server, 1, "One");
  const told = new Set(["00001"]);
  for (let again = 0; again < 2; again++) {
    await restartAfter(putBack);
    const { text } = nextNumber(server.db, "receipt");
    assert.match(text, /^[A-Z2-9]{4}-00002$/);
    told.add(text);
  }
  assert.equal(told.size, 3);
});
