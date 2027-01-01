import assert from "node:assert/strict";
import { start } from "@hms/contract/setup/setup";
import { test } from "vitest";
import { addNights } from "../src/kernel/nights.ts";
import { Browser, openHotel, OWNER } from "./hotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { countRows, currentEpoch, startTestServer } from "./testServer.ts";

test("a new server says that it has no owner, and which epoch it is in, to anyone", async () => {
  const server = await startTestServer(tempDir(), quickParts);
  const { body } = await new Browser(server).read("setup/start");
  assert.deepEqual(start.result.parse(body), { hotelName: "", hasOwner: false, isSetUp: false, restored: null, epoch: currentEpoch(server.db) });
});

test("setup from an empty server to a hotel that staff sign in to", async () => {
  const { server, owner, resetCode } = await openHotel();
  assert.ok(resetCode);
  const me = (await owner.read("people/me")).body;
  assert.deepEqual([me.role, me.mustChange, me.isOwner], ["MGT", false, true], "the owner is signed in at once");
  const why = async () => (await owner.send("setup.finish")).body.error.message;
  assert.equal(await why(), "Enter the hotel's name and address first.");

  let { version } = await owner.do("settings.setHotelName", { version: 1, name: "Palm View Lodge" });
  const details = { address: "12 Marina Road, Lagos", checkInTime: "13:00" };
  ({ version } = await owner.do("settings.setHotelDetails", { version, details }));
  assert.equal(await why(), "Choose the business date first.");
  const { workingDay } = (await owner.read("settings/hotel")).body;
  ({ version } = await owner.do("setup.setBusinessDate", { version, businessDate: workingDay }));
  assert.equal(await why(), "Add the hotel's rooms first.");
  await owner.do("setup.setRooms", { types: [{ name: "Standard", priceKobo: 3_500_000, rooms: ["101", "102"] }] });
  ({ version } = await owner.do("setup.setDepartments", { version, departments: ["front-office", "housekeeping"] }));
  await owner.do("people.createUser", { name: "Samuel Okoro", username: "sam", role: "HK" });
  await owner.do("setup.finish");
  const { body } = await new Browser(server).read("setup/start");
  assert.deepEqual([body.hotelName, body.hasOwner, body.isSetUp], ["Palm View Lodge", true, true]);

  assert.equal(await owner.refused("setup.finish"), "ALREADY_SET_UP");
  assert.equal(await owner.refused("setup.setBusinessDate", { version: version + 1, businessDate: workingDay }), "ALREADY_SET_UP");
  assert.equal(await owner.refused("setup.setRooms", { types: [{ name: "X", priceKobo: 100, rooms: ["1"] }] }), "ALREADY_SET_UP");
  const saved = (await owner.read("settings/hotel")).body;
  assert.deepEqual([saved.name, saved.version, saved.businessDate], ["Palm View Lodge", version + 1, workingDay]);
  assert.deepEqual([saved.details.address, saved.details.checkInTime, saved.details.checkOutTime], ["12 Marina Road, Lagos", "13:00", "11:00"]);
});

test("the rooms step can be done again, and then replaces everything", async () => {
  const { owner } = await openHotel();
  const type = (name: string, ...rooms: string[]) => ({ name, priceKobo: 3_500_000, rooms });
  const refused = async (...types: object[]) => (await owner.send("setup.setRooms", { types })).body.error.message;
  assert.equal(await refused(), "Add at least one room type.");
  assert.equal(await refused(type("Standard")), "Add at least one room to every type.");
  assert.equal(await refused(type("Standard", "101"), type("standard", "102")), "There is already a room type called standard.");
  assert.equal(await refused(type("Standard", "101"), type("Deluxe", "101")), "Room 101 is already on the list.");
  assert.equal(await refused({ ...type("Standard", "101"), priceKobo: 0 }), "Enter a price of at least ₦1.");

  await owner.do("setup.setRooms", { types: [type("Standard", "101"), type("Suite", "501")] });
  await owner.do("setup.setRooms", { types: [type("Deluxe", "a1", "101")] });
  const types = (await owner.read("property/roomTypes")).body.items;
  assert.deepEqual(types.map(({ name, rooms }: any) => [name, rooms]), [["Deluxe", 2]]);
  const plans = (await owner.read("property/ratePlans")).body.items;
  assert.deepEqual(plans.map(({ name, roomTypeIds }: any) => [name, roomTypeIds]), [["Standard Rate", [types[0].id]]]);
});

test("the business date is a real day in the last month, or tomorrow", async () => {
  const { owner } = await openHotel();
  const { workingDay } = (await owner.read("settings/hotel")).body;
  const set = async (businessDate: string) => (await owner.send("setup.setBusinessDate", { version: 1, businessDate })).body.error?.code;
  assert.equal(await set(addNights(workingDay, -40)), "WRONG_DAY");
  assert.equal(await set(addNights(workingDay, 3)), "WRONG_DAY");
  assert.equal(await set("2026-02-30"), "INVALID_INPUT");
  assert.equal(await set(addNights(workingDay, -20)), undefined);
  assert.equal((await owner.read("settings/hotel")).body.workingDay, workingDay, "the hotel works today, also with old books");
});

test("details, terms and extras: checked, saved whole, and each change in the audit log", async () => {
  const { owner, server } = await openHotel();
  const wrong = async (details: object) => (await owner.send("settings.setHotelDetails", { version: 1, details })).body.error.message;
  assert.match(await wrong({ bankAccountNo: "123" }), /10-digit/);
  assert.match(await wrong({ email: "nobody" }), /Enter an email/);
  assert.match(await wrong({ phone: "12 34" }), /Enter a phone number/);
  assert.match(await wrong({ tin: "tin" }), /Enter the tax number/);
  assert.match(await wrong({ checkInTime: "2 pm" }), /HH:MM/);
  await owner.do("settings.setHotelDetails", { version: 1, details: { tin: "12345678-0001", phone: "0803 123 4567", bankAccountNo: "0123456789" } });

  const terms = (await owner.read("settings/hotel")).body.bookingPolicy;
  assert.deepEqual(terms, { depositNights: 1, walkInFull: true, freeHours: 48, cancelPct: 50, noShowPct: 100, earlyPct: 50 });
  assert.equal(await owner.refused("settings.setBookingPolicy", { version: 2, policy: { ...terms, depositNights: 8 } }), "INVALID_INPUT");
  await owner.do("settings.setBookingPolicy", { version: 2, policy: { ...terms, earlyPct: 25 } });
  assert.equal(await owner.refused("settings.setBookingPolicy", { version: 2, policy: terms }), "CHANGED");

  const extras = [{ name: "Breakfast", priceKobo: 450_000, per: "night" }, { name: "Extra pillows", priceKobo: 0, per: "stay" }];
  assert.equal(await owner.refused("settings.setExtras", { version: 3, extras: [...extras, { ...extras[0], name: "breakfast" }] }), "LISTED_TWICE");
  await owner.do("settings.setExtras", { version: 3, extras });
  const saved = (await owner.read("settings/hotel")).body;
  assert.deepEqual([saved.extras, saved.bookingPolicy.earlyPct, saved.details.tin], [extras, 25, "12345678-0001"]);
  const line = server.db.prepare("SELECT before, after FROM audit_log WHERE command = 'settings.setBookingPolicy'").get() as { before: string; after: string };
  assert.deepEqual([line.before, line.after].map((text) => JSON.parse(text).bookingPolicy.earlyPct), [50, 25]);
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
  const { resetCode } = (await claim(OWNER, "first-press")).body;
  assert.match(resetCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}/);
  const again = await claim(OWNER, "first-press");
  assert.equal(again.body.error.code, "ALREADY_DONE");
  // Neither the first code nor another one. The request id is left out, because its digits can look like a code.
  const { requestId, ...error } = again.body.error;
  assert.deepEqual([Object.keys(again.body), typeof requestId], [["error"], "string"]);
  assert.doesNotMatch(JSON.stringify(error), /[A-Z2-9]{4}-[A-Z2-9]{4}/);
  assert.ok(!JSON.stringify(again.body).includes(resetCode));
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
