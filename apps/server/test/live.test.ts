import assert from "node:assert/strict";
import { ServerResponse } from "node:http";
import net from "node:net";
import { onTestFinished, test, vi } from "vitest";
import { tempDir } from "./tempDir.ts";
import { manager, testParts } from "./testParts.ts";
import { countRows, currentEpoch, send, setName, startTestServer, type TestServer } from "./testServer.ts";

interface Message { id?: string; event: string; data: any }

/** Reads a stream the way a browser does. */
async function listen(server: TestServer, { person = "manager", after }: { person?: string; after?: string } = {}) {
  const cut = new AbortController();
  onTestFinished(() => cut.abort());
  const headers: Record<string, string> = { "x-test-person": person };
  if (after) headers["last-event-id"] = after;
  const res = await fetch(`${server.url}/v1/live`, { headers, signal: cut.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);

  const messages = (async function* (): AsyncGenerator<Message> {
    let text = "";
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (text + chunk).split("\n\n");
      text = parts.pop()!;
      for (const part of parts) {
        const fields = Object.fromEntries(part.split("\n").map((line) => line.split(/: (.*)/s).slice(0, 2)));
        yield { id: fields.id, event: fields.event, data: JSON.parse(fields.data) };
      }
    }
  })();
  const next = async () => (await messages.next()).value as Message | undefined;
  return { next, cut: () => cut.abort() };
}

const changes = (messages: (Message | undefined)[]) => messages.map((message) => message?.data.version);

test("a new screen is told to load everything, and then hears each change once", async () => {
  const server = await startTestServer(tempDir());
  await setName(server, 1, "Before");
  const stream = await listen(server);
  const first = await stream.next();
  assert.equal(first!.event, "reload");
  assert.equal(first!.id, `${currentEpoch(server.db)}:1`);

  await setName(server, 2, "After");
  const event = await stream.next();
  assert.equal(event!.event, "change");
  const { at, ...rest } = event!.data;
  const { id } = server.db.prepare("SELECT id FROM hotel").get() as { id: string };
  assert.deepEqual(rest, { epoch: currentEpoch(server.db), seq: 2, topic: "hotel", record: "hotel", id, version: 3 });
  assert.equal(typeof at, "number");
  assert.doesNotMatch(JSON.stringify(event), /After/, "it says what changed, not the content");
});

test("a stream that is cut and opened again misses nothing and repeats nothing", async () => {
  const server = await startTestServer(tempDir());
  const stream = await listen(server);
  await stream.next();
  await setName(server, 1, "One");
  const last = await stream.next();
  stream.cut();
  for (let version = 2; version <= 6; version++) await setName(server, version, `Name ${version}`);

  const reopened = await listen(server, { after: last!.id });
  const missed = [await reopened.next(), await reopened.next(), await reopened.next()];
  await setName(server, 7, "While open");
  const rest = [await reopened.next(), await reopened.next(), await reopened.next()];
  assert.deepEqual(changes([...missed, ...rest]), [3, 4, 5, 6, 7, 8]);
});

test("many streams hear thousands of changes in order, also across a restart", async () => {
  const server = await startTestServer(tempDir());
  const stream = await listen(server);
  const start = await stream.next();
  await setName(server, 1, "One");
  const { epoch, topic, id } = (await stream.next())!.data;
  await server.stop();

  const again = await startTestServer(server.dataDir);
  const insert = again.db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES (?, ?, 'hotel', ?, ?, ?)");
  again.db.transaction(() => { for (let v = 3; v <= 5000; v++) insert.run(epoch, topic, id, v, Date.now()); })();
  const streams = await Promise.all([1, 2, 3].map(() => listen(again, { after: start!.id })));
  for (const each of streams) {
    for (let v = 2; v <= 5000; v++) assert.equal((await each.next())!.data.version, v);
  }
});

test("a screen that missed too much, or claims what never happened, loads everything again", async () => {
  const server = await startTestServer(tempDir());
  for (let version = 1; version <= 3; version++) await setName(server, version, `Name ${version}`);
  server.db.exec("DELETE FROM events WHERE seq <= 2");
  const epoch = currentEpoch(server.db);

  const kinds = async (after: string) => (await (await listen(server, { after })).next())!.event;
  assert.equal(await kinds(`${epoch}:1`), "reload", "event 2 is gone");
  assert.equal(await kinds(`${epoch}:2`), "change", "event 3 is still there");
  assert.equal(await kinds(`${epoch}:4`), "reload", "event 4 never happened");
  assert.equal(await kinds("another-epoch:3"), "reload");
  assert.equal(await kinds("nonsense"), "reload");

  server.db.exec("DELETE FROM events");
  assert.equal(await kinds(`${epoch}:2`), "reload", "event 3 is gone too");
});

test("a person hears only the topics they may open, and nothing about unknown ones", async () => {
  const topics = { ...testParts.topics, hotel: ["test"] };
  const server = await startTestServer(tempDir(), { ...testParts, topics });
  const insert = server.db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES (?, ?, 'x', 'x', ?, 0)");
  const open = { manager: await listen(server), cleaner: await listen(server, { person: "cleaner" }) };
  await open.manager.next();
  await open.cleaner.next();

  insert.run(currentEpoch(server.db), "no-such-topic", 1);
  await setName(server, 1, "One");
  assert.deepEqual(changes([await open.manager.next()]), [2]);

  const heard = await Promise.race([open.cleaner.next(), new Promise((resolve) => setTimeout(resolve, 200, "nothing"))]);
  assert.equal(heard, "nothing");
});

test("a stream ends when its person is no longer signed in, without telling them of the next change", async () => {
  let signedIn = true;
  const access = { identify: () => (signedIn ? manager : null) };
  const server = await startTestServer(tempDir(), { ...testParts, access, heartbeatMs: 50 });
  const stream = await listen(server);
  await stream.next();

  signedIn = false;
  assert.equal((await setName(server, 1, "One")).status, 401);
  const rest = [];
  for (let message = await stream.next(); message; message = await stream.next()) rest.push(message.event);
  assert.ok(rest.every((event) => event === "heartbeat"));
});

test("an error while serving a stream ends that stream, not the server, and not the command", async () => {
  let broken = false;
  const access = {
    identify: (req: { headers: Record<string, unknown> }) => {
      if (broken && req.headers["x-test-person"] === "cleaner") throw new Error("broken");
      return manager;
    },
  };
  for (const heartbeatMs of [50, 60_000]) {
    broken = false;
    const server = await startTestServer(tempDir(), { ...testParts, access, heartbeatMs });
    const unlucky = await listen(server, { person: "cleaner" });
    const lucky = await listen(server);
    await unlucky.next();
    await lucky.next();
    broken = true;

    // With the short time the heartbeat meets the error, and with the long one the change does.
    if (heartbeatMs === 60_000) assert.equal((await setName(server, 1, "One")).status, 200);
    await assert.rejects(async () => { while (await unlucky.next()); });
    assert.equal((await lucky.next())!.event, heartbeatMs === 50 ? "heartbeat" : "change");
  }
});

test("a screen that never reads holds up nobody, fills no memory, and is let go", async () => {
  const written = vi.spyOn(ServerResponse.prototype, "write");
  onTestFinished(() => written.mockRestore());
  const server = await startTestServer(tempDir(), { ...testParts, heartbeatMs: 1500 });
  const socket = net.connect(Number(new URL(server.url).port), "127.0.0.1");
  onTestFinished(() => { socket.destroy(); });
  socket.write("GET /v1/live HTTP/1.1\r\nHost: x\r\nX-Test-Person: manager\r\n\r\n");
  await vi.waitFor(() => assert.ok(written.mock.contexts.length > 0));
  const response = written.mock.contexts[0] as ServerResponse;

  // About 60 MB of events, more than the network between the two will hold.
  const insert = server.db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES ('e', 'hotel', 'x', ?, 1, ?)");
  const long = "x".repeat(2_000);
  server.db.transaction(() => { for (let i = 0; i < 30_000; i++) insert.run(long, Date.now()); })();

  for (let version = 1; version <= 5; version++) {
    const startedAt = performance.now();
    assert.equal((await setName(server, version, `Name ${version}`)).status, 200);
    assert.ok(performance.now() - startedAt < 1000);
  }
  assert.ok(response.writableNeedDrain, "the screen is behind");
  assert.ok(response.writableLength < 5_000_000, `${response.writableLength} bytes wait in memory`);
  await vi.waitFor(() => assert.ok(response.destroyed), { timeout: 5000 });
});

test("a heartbeat reaches the page, so it can tell a quiet hotel from a lost server", async () => {
  const server = await startTestServer(tempDir(), { ...testParts, heartbeatMs: 50 });
  const stream = await listen(server);
  await stream.next();
  const beat = await stream.next();
  assert.equal(beat!.event, "heartbeat");
  assert.equal(beat!.id, undefined, "it does not move the screen's place in the stream");
});

test("a failed command tells the screens nothing", async () => {
  const server = await startTestServer(tempDir());
  await send(server, "test.failAfterWriting", { refuse: false });
  assert.equal(countRows(server.db, "events"), 0);
});
