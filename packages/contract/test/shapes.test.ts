import assert from "node:assert/strict";
import { test } from "vitest";
import { ErrorResponse } from "../errors.ts";
import { HealthResponse } from "../health.ts";

test("an error has a code, a message and a request id", () => {
  const error = { code: "NO_ROOM_LEFT", message: "No rooms are free.", requestId: "abc" };
  assert.ok(ErrorResponse.safeParse({ error }).success);
  assert.ok(ErrorResponse.safeParse({ error: { ...error, field: "roomTypeId", details: { nights: ["2026-06-24"] } } }).success);
  for (const bad of [{ ...error, code: "no room" }, { ...error, message: "" }, { code: "X", message: "x" }]) {
    assert.ok(!ErrorResponse.safeParse({ error: bad }).success, JSON.stringify(bad));
  }
});

test("a health answer says whether the server can work, and on which versions", () => {
  assert.ok(HealthResponse.safeParse({ ok: true, version: "0.1.0", schemaVersion: 0 }).success);
  assert.ok(!HealthResponse.safeParse({ ok: true }).success);
});
