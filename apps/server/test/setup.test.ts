import assert from "node:assert/strict";
import { start } from "@hms/contract/setup/setup";
import { test } from "vitest";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { countRows, currentEpoch, startTestServer } from "./testServer.ts";

test("a new server says that it has no owner, and which epoch it is in, to anyone", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  const { body } = await new Browser(server).read("setup/start");
  assert.deepEqual(start.result.parse(body), { hotelName: "", hasOwner: false, isSetUp: false, epoch: currentEpoch(server.db) });
});

test("setup from an empty server to a hotel that staff sign in to", async () => {
  const { server, owner, resetCode } = await openHotel();
  assert.ok(resetCode);
  const me = (await owner.read("people/me")).body;
  assert.deepEqual([me.role, me.mustChange, me.isOwner], ["MGT", false, true], "the owner is signed in at once");
  assert.equal(await owner.refused("setup.finish"), "NOT_READY");

  const { version } = await owner.do("settings.setHotelName", { version: 1, name: "Palm View Lodge" });
  await owner.do("setup.setDepartments", { version, departments: ["front-office", "housekeeping"] });
  await owner.do("people.createUser", { name: "Samuel Okoro", username: "sam", role: "HK" });
  await owner.do("setup.finish");
  const { body } = await new Browser(server).read("setup/start");
  assert.deepEqual([body.hotelName, body.hasOwner, body.isSetUp], ["Palm View Lodge", true, true]);
  assert.equal(await owner.refused("setup.finish"), "ALREADY_SET_UP");
  assert.deepEqual((await owner.read("settings/hotel")).body, { name: "Palm View Lodge", version: 4 });
});

test("of twenty people who claim a new server at once, one becomes its owner", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    new Browser(server).send("setup.createOwner", { ...OWNER, username: `owner${i}` })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, ...Array(19).fill(409)]);
  assert.deepEqual(new Set(answers.filter(({ status }) => status === 409).map(({ body }) => body.error.code)), new Set(["ALREADY_SET_UP"]));
  for (const table of ["users", "staff", "owner_reset_codes", "sessions"]) assert.equal(countRows(server.db, table), 1, table);
});

test("the first step cannot be done again, sent again, or done after a restart", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  const claim = (input: object, key: string) => new Browser(server).send("setup.createOwner", input, { "idempotency-key": key });
  assert.equal((await claim(OWNER, "first-press")).status, 200);
  const again = await claim(OWNER, "first-press");
  assert.equal(again.body.error.code, "ALREADY_DONE");
  assert.doesNotMatch(JSON.stringify(again.body), /[A-Z2-9]{4}-[A-Z2-9]{4}/);
  assert.equal((await claim({ ...OWNER, username: "thief" }, "second-press")).body.error.code, "ALREADY_SET_UP");
  await server.stop();
  const restarted = await startTestServer(server.dataDir, quickParts);
  assert.equal(await new Browser(restarted).refused("setup.createOwner", { ...OWNER, username: "thief" }), "ALREADY_SET_UP");
});

test("the owner needs a name, a username that works, and a good password", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  const error = async (input: object) => (await new Browser(server).send("setup.createOwner", { ...OWNER, ...input })).body.error;
  assert.equal((await error({ name: " " })).message, "Enter a name and username.");
  assert.equal((await error({ password: "short" })).message, "Use at least 8 characters.");
  assert.equal((await error({ password: "password123" })).code, "WEAK_PASSWORD");
  assert.match((await error({ username: "olu ade" })).message, /Use only letters, numbers and dots/);
  assert.equal(countRows(server.db, "users"), 0);
});

test("switching a department off closes its screens, but not while someone works there", async () => {
  const { owner, hire } = await openHotel();
  const cleaner = await hire("HK");
  const choose = (version: number, departments: string[]) => owner.send("setup.setDepartments", { version, departments });
  const { body } = await choose(1, ["front-office"]);
  assert.deepEqual([body.error.code, body.error.message], ["DEPARTMENT_IN_USE", "Person hk works in Housekeeping. Keep it on, or change their role first."]);
  assert.equal(await cleaner.desk.refused("setup.setDepartments", { version: 1, departments: ["front-office"] }), "NOT_ALLOWED");

  const finance = await hire("FIN");
  assert.ok((await finance.desk.read("people/me")).body.screens.includes("products"));
  assert.equal((await choose(1, ["housekeeping", "finance"])).status, 200);
  assert.equal((await choose(1, ["housekeeping"])).body.error.code, "CHANGED");
  const me = (await finance.desk.read("people/me")).body;
  assert.deepEqual(me.departments, ["finance", "communications", "reports"], "what every hotel has stays on");
  assert.ok(!me.screens.includes("products"));
  assert.equal(await owner.refused("people.createUser", { name: "A Waiter", username: "waiter", role: "RT" }), "DEPARTMENT_OFF");
});
