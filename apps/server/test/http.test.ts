// Request ids and the body size limit. These break without anyone noticing: every
// normal request still works, and only refused requests lose their id or turn into 500.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { ErrorResponse } from "@hms/contract/errors";
import { HealthResponse } from "@hms/contract/health";
import express from "express";
import { pino } from "pino";
import { afterEach, beforeEach, test } from "vitest";
import { createApp } from "../src/http/app.ts";
import { errorHandler } from "../src/http/errors.ts";
import { requestId } from "../src/http/requestId.ts";
import { requestLog } from "../src/http/requestLog.ts";
import { AppError } from "../src/kernel/appError.ts";
import { openDatabase, type Db } from "../src/kernel/db.ts";
import { runMigrations } from "../src/kernel/migrate.ts";
import { tempDir } from "./tempDir.ts";

let db: Db;
let server: http.Server;
let logged: Record<string, any>[];

const log = pino({ level: "info" }, { write: (line) => { logged.push(JSON.parse(line)); } });

async function listen(app: express.Express): Promise<http.Server> {
  const listening = app.listen(0, "127.0.0.1");
  await once(listening, "listening");
  return listening;
}

const port = () => (server.address() as AddressInfo).port;
const call = (url: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port()}${url}`, init);
const post = (body: string) =>
  call("/v1/nothing", { method: "POST", headers: { "Content-Type": "application/json" }, body });

beforeEach(async () => {
  logged = [];
  const dir = tempDir();
  db = openDatabase(path.join(dir, "hotel.db"));
  runMigrations(db, { migrationsDir: path.join(dir, "none"), backupDir: dir, log: pino({ level: "silent" }) });
  server = await listen(createApp({ db, log, version: "1.2.3", api: express.Router() }));
});

afterEach(() => {
  server.close();
  server.closeAllConnections();
  db.close();
});

test("every response carries a request id", async () => {
  const res = await call("/v1/health");
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("x-request-id"));
});

test("a caller's own request id is kept, so a chain of calls has one id", async () => {
  const res = await call("/v1/health", { headers: { "x-request-id": "trace-abc-123" } });
  assert.equal(res.headers.get("x-request-id"), "trace-abc-123");
});

test("an unsafe request id is replaced, not copied into the log", async () => {
  // A raw socket, because fetch refuses to send such headers. An attacker would not use fetch.
  const answeredId = async (value: string) => {
    const socket = net.connect(port(), "127.0.0.1");
    socket.write(`GET /v1/health HTTP/1.1\r\nHost: x\r\nX-Request-Id: ${value}\r\nConnection: close\r\n\r\n`);
    let answer = "";
    for await (const chunk of socket) answer += chunk;
    return /x-request-id: (.*)\r/i.exec(answer)?.[1] ?? "";
  };
  for (const bad of ["bad id with spaces", "A".repeat(500), '{"level":60}']) {
    const id = await answeredId(bad);
    assert.notEqual(id, bad);
    assert.match(id, /^[\w-]{1,64}$/);
  }
});

test("a body that is too big is refused as 413, with its request id", async () => {
  const res = await post(JSON.stringify({ payload: "x".repeat(300 * 1024) }));
  assert.equal(res.status, 413);
  const { error } = ErrorResponse.parse(await res.json());
  assert.equal(error.code, "PAYLOAD_TOO_LARGE");
  assert.equal(error.requestId, res.headers.get("x-request-id"));
});

test("a body that is not JSON is refused as 400, and is not written to the log", async () => {
  const res = await post('{"password":"open sesame",');
  assert.equal(res.status, 400);
  assert.equal(ErrorResponse.parse(await res.json()).error.code, "INVALID_REQUEST");
  assert.doesNotMatch(JSON.stringify(logged), /open sesame/);
});

test("a normal body passes the check and reaches the routes", async () => {
  const res = await post('{"room":"204"}');
  assert.equal(res.status, 404);
  assert.equal(ErrorResponse.parse(await res.json()).error.code, "NOT_FOUND");
});

test("the log names the route, never the address, which can hold a guest's private link", async () => {
  server.close();
  const app = express().use(requestId, requestLog(log));
  app.get("/g/:token", (_req, res) => { res.end(); });
  server = await listen(app);
  await (await call("/g/s3cretLink")).text();
  await (await call("/x/s3cretLink")).text();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(logged.map((line) => line.route), ["/g/:token", "none"]);
  assert.doesNotMatch(JSON.stringify(logged), /s3cretLink/);
});

test("each request is logged once, without its query string", async () => {
  await (await call("/v1/health?token=hidden", { headers: { "x-request-id": "one" } })).text();
  await new Promise((resolve) => setImmediate(resolve));
  const lines = logged.filter((line) => line.requestId === "one");
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0]!.method, lines[0]!.route, lines[0]!.status], ["GET", "/v1/health", 200]);
  assert.equal(typeof lines[0]!.ms, "number");
  assert.doesNotMatch(JSON.stringify(logged), /hidden/);
});

test("health says yes with the versions, and no when the database cannot answer", async () => {
  const well = await call("/v1/health");
  assert.deepEqual(HealthResponse.parse(await well.json()), { ok: true, version: "1.2.3", schemaVersion: 0 });

  db.close();
  const ill = await call("/v1/health");
  assert.equal(ill.status, 503);
  assert.deepEqual(HealthResponse.parse(await ill.json()), { ok: false, version: "1.2.3", schemaVersion: null });
});

test("a refusal keeps its sentence, and a fault hides its details from the caller", async () => {
  server.close();
  const app = express().use(requestId);
  app.get("/refusal", () => {
    throw new AppError(409, "NO_ROOM_LEFT", "No rooms are free.", { field: "roomTypeId", details: { free: 0 } });
  });
  app.get("/fault", async () => { throw new Error("SELECT secret_column"); });
  app.get("/borrowed", () => { throw Object.assign(new Error("the lock service said no"), { status: 404 }); });
  app.get("/rooms/:id", (_req, res) => { res.end(); });
  server = await listen(app.use(errorHandler(log)));

  const refusal = await call("/refusal", { headers: { "x-request-id": "r1" } });
  assert.equal(refusal.status, 409);
  assert.deepEqual(await refusal.json(), {
    error: { code: "NO_ROOM_LEFT", message: "No rooms are free.", field: "roomTypeId", details: { free: 0 }, requestId: "r1" },
  });

  const fault = await call("/fault", { headers: { "x-request-id": "f1" } });
  assert.equal(fault.status, 500);
  const { error } = ErrorResponse.parse(await fault.json());
  assert.equal(error.code, "INTERNAL_ERROR");
  assert.doesNotMatch(error.message, /secret_column/);
  assert.equal(logged.find((line) => line.requestId === "f1")?.err.message, "SELECT secret_column");

  // Another library's error can carry a status too. That does not make it the caller's mistake.
  const borrowed = await call("/borrowed", { headers: { "x-request-id": "b1" } });
  assert.equal(borrowed.status, 500);
  assert.equal(logged.find((line) => line.requestId === "b1")?.err.message, "the lock service said no");

  // An address that cannot be decoded is the caller's mistake, not a fault of the server.
  assert.equal((await call("/rooms/%zz")).status, 400);
});
