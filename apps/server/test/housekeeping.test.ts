// Cleaning a room, from dirty to inspected by someone else.
import assert from "node:assert/strict";
import path from "node:path";
import { CHECKLIST, PASS_MARK } from "@hms/contract/housekeeping/cleaning";
import { test } from "vitest";
import { atDesk } from "./desk.ts";
import { OWNER } from "./hotel.ts";
import { newDatabase } from "./newDatabase.ts";
import { addRooms } from "./smallHotel.ts";
import { at, ID_CARD, openForStays } from "./stayHotel.ts";
import { tempDir } from "./tempDir.ts";
import { startDesk } from "./twoDesks.ts";

/** The stay tests' hotel with two cleaners and their supervisor. */
async function openForCleaning() {
  const hotel = await openForStays();
  const { server, hire, owner, read, clean } = hotel;
  const ada = await hire("HK", "ada");
  const ben = await hire("HK", "ben");
  const lead = await hire("HK", "lead");
  await owner.do("people.setLevel", { personId: lead.personId, level: "Supervisor" });
  const desks = { ada: atDesk(server.db, ada.personId, "HK"), ben: atDesk(server.db, ben.personId, "HK"), lead: atDesk(server.db, lead.personId, "HK") };
  type Who = keyof typeof desks;
  const room = (number: string, who: Who = "lead") => desks[who].read("housekeeping.rooms", {}).items.find((each: any) => each.number === number);
  const does = (who: Who, name: string, number: string, input?: object) => clean(name, number, desks[who], input);
  const assign = (number: string, cleanerId: string | null) => desks.lead.run("housekeeping.assignRooms", { rooms: [{ roomId: room(number).roomId, version: room(number).version, cleanerId }] });
  return { ...hotel, ada, ben, lead, desks, room, does, assign, read };
}

test("a room goes from dirty to inspected one step at a time, and back to dirty from anywhere", async () => {
  const { does, room } = await openForCleaning();
  const steps = { startCleaning: "NOT_DIRTY", finishCleaning: "NOT_STARTED", inspectRoom: "NOT_CLEAN" };
  const allows = (step: keyof typeof steps | null) => {
    for (const [name, code] of Object.entries(steps)) if (name !== step) assert.throws(() => does("lead", name, "101", name === "inspectRoom" ? { failed: [] } : {}), { code }, `${name} while ${room("101").state}`);
  };
  assert.deepEqual([room("101").state, room("101").version, room("101").changedAt], ["inspected", 0, null]);
  allows(null);
  does("lead", "cleanAgain", "101", { note: "A spill" });
  assert.deepEqual([room("101").state, room("101").note], ["dirty", "A spill"]);
  allows("startCleaning");
  does("ada", "startCleaning", "101");
  allows("finishCleaning");
  does("ada", "finishCleaning", "101");
  assert.deepEqual([room("101").state, room("101").note], ["clean", ""]);
  allows("inspectRoom");
  does("lead", "inspectRoom", "101", { failed: [] });
  assert.equal(room("101").state, "inspected");
  allows(null);
  assert.equal(room("101", "ada").isOwnWork, true);
  does("lead", "cleanAgain", "101");
  assert.equal(room("101", "ada").isOwnWork, false, "the work begins again");
});

test("nobody inspects a room that was given to them, or that they started or finished", async () => {
  const { does, room, assign, ada, ben, desks, clean, run, read } = await openForCleaning();
  does("lead", "cleanAgain", "101");
  assign("101", ada.personId);
  does("ben", "startCleaning", "101");
  does("lead", "finishCleaning", "101");
  for (const who of ["ada", "ben", "lead"] as const) {
    assert.equal(room("101", who).isOwnWork, true);
    assert.throws(() => does(who, "inspectRoom", "101", { failed: [] }), { code: "OWN_WORK" }, who);
  }
  // Whoever had it stays in the way when the room is taken back or given to another.
  for (const cleanerId of [null, ben.personId, null]) {
    assign("101", cleanerId);
    for (const who of ["ada", "ben"] as const) assert.throws(() => does(who, "inspectRoom", "101", { failed: [] }), { code: "OWN_WORK" }, who);
  }
  clean("inspectRoom", "101", { run, read }, { failed: [], notes: "Fresh flowers" });
  const [inspection] = desks.lead.read("housekeeping.inspections", {}).items;
  assert.deepEqual([inspection.roomNumber, inspection.cleanedBy, inspection.inspectedBy, inspection.isPassed, inspection.notes], ["101", "Person lead", "Olu Ade", true, "Fresh flowers"]);
});

test("a room passes with ten of the twelve right, and with fewer it is cleaned again by the same person", async () => {
  const { does, room, assign, ada, desks, server } = await openForCleaning();
  assign("101", ada.personId);
  const inspectWith = (failed: readonly string[]) => {
    does("lead", "cleanAgain", "101");
    does("ada", "startCleaning", "101");
    does("ada", "finishCleaning", "101");
    return does("lead", "inspectRoom", "101", { failed }).isPassed;
  };
  const most = CHECKLIST.length - PASS_MARK;
  assert.equal(most, 2);
  assert.equal(inspectWith(CHECKLIST.slice(0, most)), true);
  assert.equal(inspectWith(CHECKLIST.slice(0, most + 1)), false);
  const { state, note, cleanerId, isOwnWork } = room("101");
  assert.deepEqual([state, note, cleanerId, isOwnWork], ["dirty", "Clean again: it did not pass inspection", ada.personId, false]);
  does("lead", "startCleaning", "101");
  const { items, next } = desks.lead.read("housekeeping.inspections", { limit: 1 });
  assert.deepEqual([items[0].isPassed, items[0].failed], [false, CHECKLIST.slice(0, 3)]);
  assert.equal(desks.lead.read("housekeeping.inspections", { limit: 1, after: next }).items[0].isPassed, true);
  for (const sql of ["UPDATE inspections SET is_passed = 1", "DELETE FROM inspections"]) assert.throws(() => server.db.prepare(sql).run(), /only added to/, sql);
  assert.throws(() => server.db.prepare("INSERT INTO inspections SELECT 'x', room_id, inspected_by, inspected_by, 0, 1, '[]', '' FROM inspections LIMIT 1").run(), /CHECK/);
});

test("check-out, a move and a closure that had begun make a room dirty, and no one gets it until it is cleaned", async () => {
  const { inHouse, moveTo, checkOut, room, reserve, checkIn, setCleaning, owner, roomIds, night, today } = await openForCleaning();
  const bookingId = await inHouse();
  moveTo(bookingId, "102");
  checkOut(bookingId);
  const closeAndReopen = async (number: string, from: string) => {
    const { closureId } = await owner.do("property.closeRoom", { roomId: roomIds[number], from, until: null, reason: "No water" });
    await owner.do("property.reopenRoom", { closureId });
  };
  await closeAndReopen("111", today);
  await closeAndReopen("112", night(1));
  assert.deepEqual(["101", "102", "111", "112"].map((number) => room(number).state), ["dirty", "dirty", "dirty", "inspected"]);
  assert.match(room("111").note, /closed/);
  const { bookingId: next } = await reserve();
  for (const number of ["101", "102", "111"]) assert.throws(() => checkIn(next, { room: number }), { code: "ROOM_NOT_CLEAN" }, number);
  setCleaning("102", "clean");
  checkIn(next, { room: "102" });
});

test("rooms are given to cleaners who work here, all or none, and whoever leaves has none", async () => {
  const { desks, room, ada, frontId, ben, lead, owner, today } = await openForCleaning();
  const shown = (number: string, cleanerId: string | null, more = {}) => ({ roomId: room(number).roomId, version: room(number).version, cleanerId, ...more });
  const assign = (...rooms: object[]) => desks.lead.run("housekeeping.assignRooms", { rooms });
  for (const other of [frontId, lead.personId, "nobody"]) assert.throws(() => assign(shown("101", ada.personId), shown("102", other)), { code: "NOT_A_CLEANER" });
  assert.throws(() => assign(shown("101", ada.personId), shown("102", ada.personId, { version: 5 })), { code: "CHANGED" });
  assert.throws(() => assign({ roomId: "none", version: 0, cleanerId: null }), { code: "NO_SUCH_ROOM" });
  assert.equal(room("101").cleanerId, null);
  assign(shown("101", ada.personId), shown("102", ben.personId));
  assert.deepEqual([room("101").cleanerName, room("102").cleanerName, room("101").state], ["Person ada", "Person ben", "inspected"]);
  assign(shown("102", null));
  await owner.do("people.markLeft", { personId: ada.personId, lastDay: today, reason: "Moved away" });
  assert.deepEqual([room("101").cleanerId, room("102").cleanerId], [null, null]);
  assert.throws(() => assign(shown("101", ada.personId)), { code: "NOT_A_CLEANER" });
  const cleaners = desks.lead.read("housekeeping.staff", {}).items.filter(({ isCleaner }: any) => isCleaner);
  assert.deepEqual(cleaners.map(({ id }: any) => id), [ben.personId]);
});

test("a rush is for the room of a guest who comes today, and ends when it passes or the guest goes elsewhere", async () => {
  const { run, reserve, room, does, roomIds, night, owner, today, checkIn } = await openForCleaning();
  const rush = (bookingId: string) => run("housekeeping.requestRush", { bookingId });
  const into = (number: string, from = 0) => reserve({ arrival: night(from), rooms: [{ roomId: roomIds[number], from: night(from) }] });
  const { bookingId } = await into("101");
  assert.throws(() => rush(bookingId), { code: "ALREADY_READY" });
  does("lead", "cleanAgain", "101");
  rush(bookingId);
  assert.throws(() => rush(bookingId), { code: "ALREADY_ASKED" });
  assert.equal(room("101").arrival.isRush, true);
  does("ada", "startCleaning", "101");
  does("ada", "finishCleaning", "101");
  assert.equal(room("101").arrival.isRush, true, "it still has to pass");
  does("lead", "inspectRoom", "101", { failed: [] });
  does("lead", "cleanAgain", "101");
  assert.equal(room("101").arrival.isRush, false);
  rush(bookingId);
  checkIn(bookingId, { room: "102" });
  assert.equal(room("101").arrival, null);

  for (const other of [(await reserve()).bookingId, (await into("111", 1)).bookingId]) assert.throws(() => rush(other), { code: "NOT_ARRIVING" });
  const { bookingId: closed } = await into("112");
  await owner.do("property.closeRoom", { roomId: roomIds["112"], from: today, until: null, reason: "No water" });
  assert.throws(() => rush(closed), { code: "ROOM_CLOSED" });
});

test("a cleaner sees what cleaning needs, and no name, phone, ID number or bill", async () => {
  const { ada, lead, inHouse, reserve, roomIds, night, server, roomNow, owner } = await openForCleaning();
  const bookingId = await inHouse({ nights: 1, requests: "Call my wife on 0805 111 2222" });
  await reserve({ arrival: night(0), rooms: [{ roomId: roomIds["102"], from: night(0) }], eta: "15:30" });
  at(1, "09:00");
  assert.equal((await ada.desk.signIn(ada.username, ada.password)).status, 200);
  assert.equal((await owner.signIn(OWNER.username, OWNER.password)).status, 200);
  const stream = await ada.desk.listen();
  await stream.next();
  await ada.desk.do("housekeeping.setDoNotDisturb", { roomId: roomIds["101"], isOn: true });
  const heard = [await stream.next()];
  assert.deepEqual([heard[0]!.data.topic, heard[0]!.data.id], ["doNotDisturb", roomIds["101"]]);
  await owner.do("housekeeping.recordWelfareCheck", { roomId: roomIds["101"], outcome: "no answer", note: "Call 0805 111 2222" });
  await owner.do("property.closeRoom", { roomId: roomIds["112"], from: night(2), until: null, reason: "No water" });
  while (heard.at(-1)!.data.record !== "roomClosure") heard.push(await stream.next());
  assert.deepEqual([heard.at(-1)!.data.topic, heard.at(-1)!.data.id], ["nights", ""], "the board loads who comes today again");
  await ada.desk.do("housekeeping.setDoNotDisturb", { roomId: roomIds["101"], isOn: false, reason: "Call 0805 111 2222" });
  await ada.desk.do("housekeeping.setDoNotDisturb", { roomId: roomIds["101"], isOn: true });
  const seen: Record<string, any> = {};
  for (const name of ["rooms", "doNotDisturb", "doNotDisturbLog", "entries", "staff", "alerts"]) {
    const { status, body } = await ada.desk.read(`housekeeping/${name}`);
    assert.equal(status, 200, name);
    seen[name] = body;
  }
  const { guest, isDoNotDisturb } = seen.rooms.items.find(({ number }: any) => number === "101");
  assert.deepEqual([guest, isDoNotDisturb], [{ adults: 1, children: 0, requests: null, leavesBy: "11:00" }, true]);
  const [{ guestName, checks }] = seen.doNotDisturb.items;
  assert.deepEqual([guestName, checks.map(({ outcome, note }: any) => [outcome, note])], [null, [["no answer", null]]]);
  assert.deepEqual([seen.doNotDisturbLog.items[0].endedBy, seen.doNotDisturbLog.items[0].reason], ["Person ada", null]);
  const { name, phone, number } = server.db.prepare("SELECT g.name, g.phone, b.number FROM bookings b JOIN guests g ON g.id = b.guest_id WHERE b.id = ?").get(bookingId) as Record<string, string>;
  const all = JSON.stringify([seen, heard]);
  for (const secret of [name!, phone!, number!, ID_CARD.number, "0805 111", bookingId, "Kobo", "folio"]) assert.ok(!all.includes(secret), secret);
  for (const closed of ["frontOffice/rooms", `reservations/booking?bookingId=${bookingId}`, `security/keys?bookingId=${bookingId}`, "guests/list"]) {
    assert.notEqual((await ada.desk.read(closed)).status, 200, closed);
  }
  assert.equal(roomNow("101").bookingId, bookingId, "the desk does see it");
  assert.equal((await lead.desk.signIn(lead.username, lead.password)).status, 200);
  const theirs = (await lead.desk.read("housekeeping/rooms")).body.items.find(({ number: each }: any) => each === "101");
  assert.match(theirs.guest.requests, /0805 111/, "a supervisor does, and can pass it on");
});

test("of two programs that change one room, one does and the other is told that it changed, every time", async () => {
  const ROUNDS = 50;
  const dataDir = tempDir();
  const db = newDatabase(dataDir);
  const rooms = Array.from({ length: ROUNDS }, (_, n) => String(100 + n));
  addRooms(db, { Suite: rooms });
  db.exec("INSERT INTO staff (id, name, job_title, department, level, created_at, updated_at) VALUES ('test', 'Ada', '', 'Housekeeping', 'Staff', 0, 0)");
  db.exec("INSERT INTO room_cleaning (room_id, state, version, changed_at, changed_by) SELECT id, 'dirty', 1, 0, 'test' FROM rooms");
  const programs = ["A", "B"].map((name) => startDesk("runCommands.ts", path.join(dataDir, "hotel.db"), name));
  await Promise.all(programs.map(({ answer }) => answer()));
  for (const [n, roomId] of rooms.entries()) {
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    const inputs = [["housekeeping.startCleaning", { roomId, version: 1 }], ["housekeeping.cleanAgain", { roomId, version: 1 }]] as const;
    programs.forEach(({ tell }, i) => { const [name, input] = inputs[(i + n) % 2]!; tell(JSON.stringify({ name, input })); });
    assert.deepEqual((await answers).map((line) => JSON.parse(line).refused ?? "done").toSorted(), ["CHANGED", "done"], `round ${n}`);
    assert.equal(db.prepare("SELECT version FROM room_cleaning WHERE room_id = ?").pluck().get(roomId), 2);
  }
  db.close();
});
