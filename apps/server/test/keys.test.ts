// Door codes and ID numbers: where they are, where they never are, and when a code stops.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Secret } from "@hms/contract/secret";
import { pino } from "pino";
import { test, vi } from "vitest";
import { LockOffline } from "../src/adapters/locks/lock.ts";
import { timeOn } from "../src/kernel/businessDate.ts";
import { openHotelKey, seal, unseal } from "../src/kernel/hotelKey.ts";
import { tellLock } from "../src/modules/security/tellLock.ts";
import { atDesk } from "./desk.ts";
import { Browser } from "./hotel.ts";
import { newDatabase } from "./newDatabase.ts";
import { ID_CARD, openForStays } from "./stayHotel.ts";
import { tempDir } from "./tempDir.ts";
import { doors, quickParts } from "./testParts.ts";
import { startTestServer } from "./testServer.ts";

const NUMBER = new Secret(ID_CARD.number);

/** With a real desk, so that the jobs for the lock run. */
async function openWithDoors() {
  const hotel = await openForStays();
  const { front, reserve, arriving, keysOf, roomIds } = hotel;
  const letIn = async ({ room = "101", ...choices }: Record<string, any> = {}) => {
    const { bookingId } = await reserve(choices);
    await front.do("frontOffice.checkIn", arriving(bookingId, { room }));
    return bookingId;
  };
  const locks = (bookingId: string) => [...new Set(keysOf(bookingId).map(({ lock }) => lock))];
  const until = (bookingId: string, state: string) => vi.waitFor(() => assert.deepEqual(locks(bookingId), [state]), { timeout: 5000 });
  const opens = (room: string, code: string) => doors.opens(roomIds[room]!, code, Date.now());
  return { ...hotel, letIn, until, opens };
}

test("a code opens the guest's door only, and stops at check-out", async () => {
  const { letIn, codeOf, until, opens, front, server, keysOf } = await openWithDoors();
  const bookingId = await letIn();
  const code = await codeOf(bookingId);
  assert.match(code, /^\d{6}$/);
  await until(bookingId, "done");
  assert.deepEqual([opens("101", code), opens("102", code)], [true, false]);
  const { id: keyId } = keysOf(bookingId).find(({ kind }) => kind === "code");
  await front.do("frontOffice.checkOut", { bookingId });
  await until(bookingId, "done");
  assert.equal(opens("101", code), false);
  assert.equal(await front.refused("security.showCode", { keyId }), "KEY_ENDED");
  assert.deepEqual(server.db.prepare("SELECT DISTINCT sealed_code FROM door_keys").pluck().all(), [null], "the code is gone for good");
  assert.throws(() => server.db.prepare("UPDATE door_keys SET ended_at = NULL, ended_by = NULL").run(), /never works again/);
});

test("a move ends the old code and makes a new one", async () => {
  const { letIn, codeOf, until, opens, front, see, roomIds } = await openWithDoors();
  const bookingId = await letIn({ nights: 2 });
  const code = await codeOf(bookingId);
  await front.do("frontOffice.moveRoom", { bookingId, version: see(bookingId).version, roomId: roomIds["102"], reason: "Noisy lift", totalKobo: see(bookingId).totalKobo });
  await until(bookingId, "done");
  const next = await codeOf(bookingId);
  assert.deepEqual([opens("101", code), opens("102", next), opens("101", next)], [false, true, next === code]);
});

test("a lock that is out of reach at check-out is told again until it answers, and the guest is not kept waiting", async () => {
  const { letIn, codeOf, until, opens, front, see, server } = await openWithDoors();
  const bookingId = await letIn();
  const code = await codeOf(bookingId);
  await until(bookingId, "done");
  const away = vi.spyOn(doors, "take").mockRejectedValue(new LockOffline("no internet"));
  await front.do("frontOffice.checkOut", { bookingId });
  assert.equal(see(bookingId).status, "departed");
  await until(bookingId, "offline");
  assert.equal(opens("101", code), true, "nobody could tell it");
  assert.equal(doors.opens(see(bookingId).roomId, code, timeOn(see(bookingId).departure, "11:00")), false, "it stops by itself at the check-out time");
  assert.equal(server.db.prepare("SELECT count(*) FROM jobs WHERE kind = 'tellLock'").pluck().get(), 2);
  away.mockRestore();
  vi.setSystemTime(Date.now() + 60_000);
  await until(bookingId, "done");
  assert.equal(opens("101", code), false);
});

test("a try that comes late can't bring an ended key back, and a silent lock is given up on", async () => {
  const { inHouse, checkOut, keysOf, server } = await openForStays();
  const bookingId = await inHouse();
  const [key] = keysOf(bookingId);
  const { db } = server;
  const job = { db, now: Date.now(), save: (work: (changed: () => void) => void) => work(() => {}) };
  const tell = (lock = doors, ms?: number) => tellLock(lock, ms).run({ keyId: key.id }, job);
  const lockState = () => keysOf(bookingId)[0].lock;
  const silent = { ...doors, put: () => new Promise<void>(() => {}), take: async () => { throw new Error("refused"); } };
  await assert.rejects(tell(silent, 20), /did not answer/);
  assert.equal(lockState(), "offline");

  // The guest leaves while the lock is still answering to the key.
  const slow = Promise.withResolvers<void>();
  const answering = tell({ ...doors, put: () => slow.promise });
  checkOut(bookingId);
  slow.resolve();
  await answering;
  assert.equal(lockState(), "working", "the lock only confirmed what is not true any more");
  await assert.rejects(tell(silent), /refused/);
  assert.equal(lockState(), "failed");
  const put = vi.spyOn(doors, "put");
  await tell();
  assert.deepEqual([lockState(), put.mock.calls.length], ["done", 0], "every try from now on ends it");
});

test("door codes and ID numbers are in no log, job, event, answer or message to central, and who looked is written down", async () => {
  const { server, front, letIn, until } = await openWithDoors();
  const first = await letIn();
  await until(first, "done");
  await front.do("frontOffice.checkOut", { bookingId: first });
  await server.stop();

  const lines: string[] = [];
  const again = await startTestServer(server.dataDir, quickParts, pino({ level: "trace" }, { write: (line) => { lines.push(line); } }));
  openHotelKey(again.db, again.dataDir);
  const desk = new Browser(again);
  for (const [name, value] of front.cookies) desk.cookies.set(name, value);
  const ownerId = again.db.prepare("SELECT created_by FROM bookings").pluck().get() as string;
  const { read } = atDesk(again.db, ownerId);
  const { guestId } = read("reservations.booking", { bookingId: first }).booking;

  vi.spyOn(doors, "put").mockRejectedValue(new LockOffline("no internet"));
  const { items: [type] } = read("property.roomTypes", {});
  const { items: [plan] } = read("property.ratePlans", {});
  const { workingDay } = read("frontOffice.today", {});
  const { totalKobo } = read("property.quote", { ratePlanId: plan.id, roomTypeId: type.id, from: workingDay, nights: 1 });
  const room = read("frontOffice.rooms", {}).items.find(({ number }: any) => number === "102");
  const { bookingId } = await desk.do("frontOffice.walkIn", {
    guest: { name: "Musa Bello", phone: "0803 999 1111" }, roomTypeId: type.id, ratePlanId: plan.id, nights: 1, adults: 1, totalKobo,
    roomId: room.roomId, idCard: { ...ID_CARD, number: "90909090909" }, signature: "paper",
  });
  const key = read("security.keys", { bookingId }).items.find(({ kind }: any) => kind === "code");
  const { code } = await desk.do("security.showCode", { keyId: key.id });
  const { number } = await desk.do("guests.showIdNumber", { guestId });
  assert.equal(number, ID_CARD.number);
  await vi.waitFor(() => assert.ok(lines.some((line) => line.includes("no internet"))), { timeout: 5000 });


  const onDisk = ["hotel.db", "hotel.db-wal"].map((file) => fs.readFileSync(path.join(again.dataDir, file), "latin1")).join();
  assert.ok(onDisk.includes("Musa Bello"));
  for (const place of [onDisk, lines.join()]) {
    assert.ok(place.length > 1000);
    for (const secret of [code, number, "90909090909"]) assert.ok(!new RegExp(`(?<![\\d.])${secret}(?!\\d)`).test(place), secret);
  }
  const central = JSON.stringify(again.db.prepare("SELECT * FROM outbox").all());
  for (const word of ["doorKey", "validUntil", "lastFour", "90909090909"]) assert.ok(!central.includes(word), word);
  // The last four as a whole value. Random ids have the same four digits in them now and then.
  assert.ok(!/(?<![\w-])0909(?![\w-])/.test(central), "the last four");
  const looked = again.db.prepare("SELECT command FROM audit_log WHERE command IN ('security.showCode', 'guests.showIdNumber') ORDER BY n").pluck().all();
  assert.deepEqual(looked, ["security.showCode", "guests.showIdNumber"]);
});

test("Security sees that a guest has a code, and never the code; the front desk and managers do", async () => {
  const { inHouse, keysOf, codeOf, hire, owner } = await openForStays();
  const bookingId = await inHouse();
  const { id: keyId } = keysOf(bookingId).find(({ kind }) => kind === "code");
  for (const role of ["SEC", "IT"] as const) {
    const { desk } = await hire(role);
    assert.equal((await desk.read(`security/keys?bookingId=${bookingId}`)).status, 200);
    assert.equal(await desk.refused("security.showCode", { keyId }), "NOT_ALLOWED");
  }
  assert.match(await codeOf(bookingId), /^\d{6}$/);
  await owner.do("security.showCode", { keyId });
});

test("no two keys on one door have the same code", async () => {
  const { inHouse, codeOf, setCleaning, checkOut } = await openForStays();
  const random = vi.spyOn(crypto, "randomInt");
  random.mockImplementation(() => 42);
  const first = await inHouse({ nights: 1 });
  assert.equal(await codeOf(first), "000042");
  checkOut(first);
  setCleaning("101", "clean");
  // The lock was not told yet, so that code may still open this door.
  random.mockImplementationOnce(() => 42).mockImplementationOnce(() => 43);
  assert.equal(await codeOf(await inHouse()), "000043");
  random.mockImplementation(() => 42);
  assert.equal(await codeOf(await inHouse({ room: "102" })), "000042", "on another door it does no harm");
});

test("the ID is seen at each check-in, its number is encrypted, and the profile shows the last four figures", async () => {
  const { server, inHouse, see, read, frontId, front } = await openForStays();
  const bookingId = await inHouse();
  const { guestId } = see(bookingId);
  const { guest } = read("guests.guest", { guestId });
  assert.deepEqual(guest.idCard, { type: "NIN", lastFour: "6789", expiresOn: null, seenAt: Date.now() });
  const sealed = server.db.prepare("SELECT sealed_number FROM guest_ids").pluck().get() as Buffer;
  assert.ok(!sealed.includes(ID_CARD.number));
  assert.equal((await front.do("guests.showIdNumber", { guestId })).number, ID_CARD.number);
  assert.equal(server.db.prepare("SELECT person_id FROM audit_log WHERE command = 'guests.showIdNumber'").pluck().get(), frontId);
  sealed[20]! ^= 1;
  assert.throws(() => unseal(server.db, sealed), /authenticate/);
});

test("the hotel's key is made once, only its owner may read it, and without the right one the server does not start", async () => {
  const dir = tempDir();
  const file = path.join(dir, "hotel.key");
  const db = newDatabase(dir);
  openHotelKey(db, dir);
  const key = fs.readFileSync(file, "utf8");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const sealed = seal(db, NUMBER);
  openHotelKey(db, dir);
  assert.equal(fs.readFileSync(file, "utf8"), key);
  assert.equal(unseal(db, sealed).reveal(), ID_CARD.number);
  assert.notDeepEqual(seal(db, NUMBER), sealed, "the same number never looks the same twice");

  for (const wrong of [null, "", key.slice(2), "ab".repeat(32)]) {
    if (wrong === null) fs.rmSync(file);
    else fs.writeFileSync(file, wrong);
    assert.throws(() => openHotelKey(db, dir), /hotel\.key is missing or damaged, or is not this hotel's/);
    assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null, wrong, "it makes no new one");
  }
  // A copy of the database from before there was a key. The damaged file may still be the only one for newer copies.
  db.prepare("UPDATE hotel SET key_id = NULL").run();
  fs.writeFileSync(file, key.slice(2));
  assert.throws(() => openHotelKey(db, dir), /damaged/);
  assert.equal(fs.readFileSync(file, "utf8"), key.slice(2));
  fs.writeFileSync(file, "ab".repeat(32));
  db.prepare("UPDATE hotel SET key_id = 'another'").run();
  db.close();
  await assert.rejects(startTestServer(dir), /hotel\.key/);
});
