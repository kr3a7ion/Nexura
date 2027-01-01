import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import { Secret } from "@hms/contract/secret";
import express from "express";
import { pino } from "pino";
import { onTestFinished, test } from "vitest";
import { writeCookies } from "../src/http/cookies.ts";
import { errorHandler } from "../src/http/errors.ts";
import { guard } from "../src/http/guard.ts";
import { Browser, openHotel } from "./hotel.ts";
import { quickParts } from "./testParts.ts";

const sendFrom = async (desk: Browser, origin: Record<string, string>, name = "people.signOut") => {
  const { status, body } = await desk.send(name, {}, origin);
  return status === 200 ? "done" : body.error.code;
};

test("a change is refused unless it comes from the server's own pages", async () => {
  const { server, owner } = await openHotel();
  const port = new URL(server.url).port;
  const others = [
    "https://evil.example", `http://evil.example:${port}`, "http://127.0.0.1:1", `https://127.0.0.1:${port}`, "null", "",
    `${server.url}.evil.example`,
  ];
  for (const origin of others) {
    for (const { name } of quickParts.declared) assert.equal(await sendFrom(owner, { origin }, name), "WRONG_ORIGIN", `${origin} ${name}`);
  }
  assert.equal((await owner.read("people/me")).status, 200, "nothing happened");
  assert.equal(await sendFrom(owner, { origin: `http://localhost:${port}` }), "done");
});

test("a change that does not say where it comes from is refused", async () => {
  const { server, owner } = await openHotel();
  const res = await fetch(`${server.url}/v1/commands/people.signOut`, { method: "POST", headers: owner.headers() });
  assert.equal(((await res.json()) as any).error.code, "WRONG_ORIGIN");
});

test("no other website is told it may read the answers, and nothing is kept in a cache", async () => {
  const { server, owner } = await openHotel();
  const headers = { ...owner.headers(), origin: "https://evil.example" };
  const res = await fetch(`${server.url}/v1/people/me`, { headers });
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("a page of another website can't make this server read anything, also under a name of its own", async () => {
  const { server } = await openHotel();
  const { port } = new URL(server.url);
  const ask = async (headers: Record<string, string>) => {
    const req = http.get(`${server.url}/v1/setup/start`, { headers });
    const [res] = await once(req, "response") as [http.IncomingMessage];
    res.resume();
    return res.statusCode;
  };
  assert.equal(await ask({ "sec-fetch-site": "cross-site" }), 403);
  assert.equal(await ask({ "sec-fetch-site": "same-site" }), 403);
  assert.equal(await ask({ "sec-fetch-site": "same-origin", host: `evil.example:${port}` }), 403);
  assert.equal(await ask({ "sec-fetch-site": "same-origin", host: `localhost:${port}` }), 200);
  assert.equal(await ask({}), 200);
});

const lan = Object.values(os.networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal)?.address;

test.skipIf(!lan)("over plain HTTP nobody signs in from another computer, whatever a proxy header says", async () => {
  const origins = new Set<string>();
  const app = express().use(guard(origins));
  app.get("/", (_req, res) => { res.json("in"); });
  app.use(errorHandler(pino({ level: "silent" })));
  const listening = app.listen(0, "0.0.0.0");
  await once(listening, "listening");
  onTestFinished(() => { listening.close(); });
  const { port } = listening.address() as AddressInfo;
  origins.add(`http://127.0.0.1:${port}`);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
  for (const headers of [{}, { "x-forwarded-proto": "https", "x-forwarded-for": "127.0.0.1" }]) {
    const res = await fetch(`http://${lan}:${port}/`, { headers });
    assert.equal(((await res.json()) as any).error.code, "HTTPS_REQUIRED");
  }
});

test("over HTTPS the cookies are marked secure, and over plain HTTP they are not", async () => {
  for (const encrypted of [true, false]) {
    const app = express();
    app.get("/", (req, res) => {
      Object.defineProperty(req.socket, "encrypted", { value: encrypted });
      writeCookies(req, res, [{ name: "a", value: new Secret("b"), keepMs: 1000 }, { name: "c", value: null, keepMs: undefined }]);
      res.end();
    });
    const listening = app.listen(0, "127.0.0.1");
    await once(listening, "listening");
    onTestFinished(() => { listening.close(); });
    const cookies = (await fetch(`http://127.0.0.1:${(listening.address() as AddressInfo).port}/`)).headers.getSetCookie();
    assert.equal(cookies.length, 2);
    for (const cookie of cookies) {
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.equal(/; Secure/.test(cookie), encrypted);
    }
  }
});
