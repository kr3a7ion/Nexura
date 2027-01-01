import assert from "node:assert/strict";
import { ErrorResponse } from "@hms/contract/errors";
import { beforeEach, describe, test } from "vitest";
import { tempDir } from "./tempDir.ts";
import { quickParts, testParts } from "./testParts.ts";
import { countRows, hotelRow, send, setName, startTestServer, type TestServer } from "./testServer.ts";

const SAVED_BY_COMMANDS = ["audit_log", "outbox", "events", "jobs", "idempotency_keys"];

let server: TestServer;
beforeEach(async () => { server = await startTestServer(tempDir()); });

/** How many rows each table has that commands add to. */
const counts = () => Object.fromEntries(SAVED_BY_COMMANDS.map((table) => [table, countRows(server.db, table)]));

const refusedWith = (answer: { status: number; body: unknown }, status: number, code: string) => {
  assert.equal(ErrorResponse.parse(answer.body).error.code, code);
  assert.equal(answer.status, status);
};

test("a command saves its change, and with it a line, an event and a row for central", async () => {
  const before = counts();
  const answer = await setName(server, 1, "  Palm Court  ");
  assert.deepEqual(answer, { status: 200, body: { version: 2 } });
  assert.deepEqual(hotelRow(server.db), { name: "Palm Court", version: 2 });
  assert.deepEqual(counts(), {
    audit_log: before.audit_log! + 1, outbox: 1, events: 1, jobs: before.jobs, idempotency_keys: 1,
  });

  const line = server.db.prepare("SELECT * FROM audit_log ORDER BY n DESC").get() as Record<string, unknown>;
  assert.deepEqual(
    [line.command, line.person_id, line.device_id, line.record],
    ["settings.setHotelName", "p-1", null, "hotel"],
  );
  assert.deepEqual([JSON.parse(line.before as string).name, JSON.parse(line.after as string).name], ["", "Palm Court"]);
  const { data, ...sent } = server.db.prepare("SELECT record_type, version, op, data FROM outbox").get() as Record<string, unknown>;
  assert.deepEqual(sent, { record_type: "hotel", version: 2, op: "save" });
  assert.equal(JSON.parse(data as string).name, "Palm Court");
});

describe("who may call", () => {
  test("without signing in, only what is meant for it", async () => {
    const real = await startTestServer(tempDir(), quickParts);
    const open = [];
    for (const { name, screens } of quickParts.declared) {
      // The header that signs in to the other tests means nothing to the real server.
      const answer = await send(real, name, {}, { person: "manager" });
      if (answer.status === 400) open.push(name);
      else refusedWith(answer, 401, screens === "tablet" ? "NOT_PAIRED" : "NOT_SIGNED_IN");
    }
    assert.deepEqual(open.sort(), ["people.signIn", "people.useResetCode", "setup.createOwner", "setup.restore", "signature.pairTablet"]);
    assert.equal((await fetch(`${real.url}/v1/live`, { headers: { "x-test-person": "manager" } })).status, 401);
  });

  test("only a person who can open one of the command's screens", async () => {
    refusedWith(await setName(server, 1, "Mine", { person: "nobody" }), 401, "NOT_SIGNED_IN");
    refusedWith(await setName(server, 1, "Mine", { person: "cleaner" }), 403, "NOT_ALLOWED");
    assert.equal(hotelRow(server.db).version, 1);
  });
});

describe("what is sent", () => {
  test("input of the wrong shape is refused, and the field is named", async () => {
    const answer = await setName(server, 1, "   ");
    refusedWith(answer, 400, "INVALID_INPUT");
    assert.equal(answer.body.error.field, "name");
    assert.equal(answer.body.error.message, "Enter the hotel's name.");
    refusedWith(await send(server, "settings.setHotelName", { version: 1, name: "A", extra: 1 }), 400, "INVALID_INPUT");
    refusedWith(await send(server, "settings.setHotelName", undefined), 400, "INVALID_INPUT");
  });

  test("a command without a usable key, or without the epoch, is refused", async () => {
    refusedWith(await setName(server, 1, "A", { key: "" }), 400, "INVALID_REQUEST");
    refusedWith(await setName(server, 1, "A", { key: "k".repeat(200) }), 400, "INVALID_REQUEST");
    refusedWith(await setName(server, 1, "A", { epoch: "" }), 400, "INVALID_REQUEST");
  });

  test("a command that does not exist is not found", async () => {
    refusedWith(await send(server, "settings.nothing", {}), 404, "NOT_FOUND");
  });
});

describe("sending twice", () => {
  test("the same key sent 50 times at once changes one row, and everyone gets the first answer", async () => {
    const answers = await Promise.all(Array.from({ length: 50 }, () => setName(server, 1, "Once", { key: "same-key-50" })));
    for (const answer of answers) assert.deepEqual(answer, { status: 200, body: { version: 2 } });
    assert.deepEqual(hotelRow(server.db), { name: "Once", version: 2 });
    assert.equal(countRows(server.db, "events"), 1);
    assert.equal(countRows(server.db, "idempotency_keys"), 1);
  });

  test("the first answer still comes back after a restart", async () => {
    await setName(server, 1, "Once", { key: "before-restart" });
    await server.stop();
    server = await startTestServer(server.dataDir);
    assert.deepEqual(await setName(server, 1, "Once", { key: "before-restart" }), { status: 200, body: { version: 2 } });
    assert.equal(countRows(server.db, "events"), 1);
  });

  test("a key used again for something else, or by someone else, is refused", async () => {
    await setName(server, 1, "Once", { key: "used-key" });
    refusedWith(await setName(server, 2, "Twice", { key: "used-key" }), 409, "KEY_REUSED");
    refusedWith(await send(server, "test.failAfterWriting", { refuse: true }, { key: "used-key" }), 409, "KEY_REUSED");
    assert.equal(hotelRow(server.db).name, "Once");
  });

  test("a refusal is not kept, so the same press can be tried again", async () => {
    refusedWith(await setName(server, 2, "Early", { key: "try-again" }), 409, "CHANGED");
    await setName(server, 1, "First");
    assert.equal((await setName(server, 2, "Early", { key: "try-again" })).status, 200);
  });
});

test("two changes to one version: the first is saved and the second is told what changed", async () => {
  const answers = await Promise.all([setName(server, 1, "Palm Court"), setName(server, 1, "Palm Garden")]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  const refused = answers.find((answer) => answer.status === 409)!;
  refusedWith(refused, 409, "CHANGED");
  const { name, version } = refused.body.error.details.current;
  assert.deepEqual({ name, version }, hotelRow(server.db));
  assert.equal(hotelRow(server.db).version, 2);
});

test("a command that fails or refuses after writing leaves nothing", async () => {
  const before = counts();
  refusedWith(await send(server, "test.failAfterWriting", { refuse: false }), 500, "INTERNAL_ERROR");
  refusedWith(await send(server, "test.failAfterWriting", { refuse: true }), 422, "TOO_LATE");
  assert.deepEqual(hotelRow(server.db), { name: "", version: 1 });
  assert.deepEqual(counts(), before);
});

test("a handler that waits, or queues a job nobody can do, is a fault and leaves nothing", async () => {
  const before = counts();
  for (const unknownJob of [false, true]) {
    refusedWith(await send(server, "test.waitForNetwork", { unknownJob }), 500, "INTERNAL_ERROR");
  }
  assert.deepEqual(hotelRow(server.db), { name: "", version: 1 });
  assert.deepEqual(counts(), before);
});

test("a secret is answered once, and is in no table, even when a command is careless with it", async () => {
  const input = { password: "tell-nobody-1", note: "for the guest" };
  const first = await send(server, "test.giveCode", input, { key: "secret-key" });
  assert.deepEqual(first, { status: 200, body: { note: "for the guest", code: "tell-nobody-2" } });

  const tables = server.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
  for (const table of tables) {
    assert.doesNotMatch(JSON.stringify(server.db.prepare(`SELECT * FROM ${table}`).all()), /tell-nobody/, table);
  }
  assert.match(JSON.stringify(server.db.prepare("SELECT after FROM audit_log").all()), /for the guest/);

  const again = await send(server, "test.giveCode", input, { key: "secret-key" });
  refusedWith(again, 409, "ALREADY_DONE");
  assert.doesNotMatch(JSON.stringify(again.body), /tell-nobody/);
  assert.equal(countRows(server.db, "events"), 1);
});

test("the server does not start when a declared command has no handler", async () => {
  const parts = { ...testParts, handlers: [] };
  await assert.rejects(startTestServer(tempDir(), parts), /setup\.createOwner has no handler/);
});
