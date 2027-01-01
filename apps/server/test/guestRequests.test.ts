// What guests ask for, and wake-up calls that must not be forgotten.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import { timeOn } from "../src/kernel/businessDate.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { watchWakeUps } from "../src/modules/guestRequests/watchWakeUps.ts";
import { atDesk } from "./desk.ts";
import { GUEST } from "./propertyHotel.ts";
import { at, openForStays } from "./stayHotel.ts";
import { startDesk } from "./twoDesks.ts";

const MINUTE = 60_000;
const SHIRT = 150_000;
const after = (ms: number) => { vi.setSystemTime(Date.now() + ms); };

/** A guest in room 101 who can ask for things, a front desk and two cleaners. */
async function openForRequests() {
  const hotel = await openForStays();
  const { server, owner, hire, inHouse, read, run, frontId, roomIds } = hotel;
  const { db } = server;
  const { version } = (await owner.read("settings/hotel")).body;
  await owner.do("settings.setLaundryPrices", { version, laundry: { prices: [{ item: "Shirt", priceKobo: SHIRT }, { item: "Dress", priceKobo: 333_333 }] } });
  const ada = await hire("HK", "ada");
  const ben = await hire("HK", "ben");
  const desk = atDesk(db, frontId, "FD");
  const bookingId = await inHouse({ nights: 3 });
  const ask = (input: object) => desk.run("guestRequests.addRequest", { bookingId, ...input }).requestId as string;
  const open = () => read("guestRequests.openRequests", {}).items as any[];
  const find = (requestId: string) => [...open(), ...read("guestRequests.closedRequests", {}).items].find(({ id }) => id === requestId);
  const act = (name: string, requestId: string, more: object = {}, who: { run: typeof run } = desk) => who.run(`guestRequests.${name}`, { requestId, version: find(requestId).version, ...more });
  const calls = () => read("guestRequests.wakeUps", {}).items as any[];
  /** What the job told, as the ids of calls. */
  const watch = async () => {
    const told: string[] = [];
    await watchWakeUps.run({}, { db, now: Date.now(), save: (work: any) => immediateTransaction(db, () => work((change: any) => told.push(change.after.isMissed ? "missed" : "due"))) } as never);
    return told;
  };
  const give = (number: string, cleanerId: string | null) => {
    const room = read("housekeeping.rooms", {}).items.find((each: any) => each.number === number);
    run("housekeeping.assignRooms", { rooms: [{ roomId: roomIds[number], version: room.version, cleanerId }] });
  };
  const laundryOn = (id: string) => hotel.own(id).lines.filter(({ category, kind }: any) => kind === "charge" && category === "Laundry") as any[];
  return { ...hotel, db, desk, ada, ben, bookingId, ask, open, find, act, calls, watch, give, laundryOn };
}

test("a request goes to its department, one person takes it, and each step is kept with its time", async () => {
  const { ask, find, act, ada, desk, db, hire, open } = await openForRequests();
  const cleaner = atDesk(db, ada.personId, "HK");
  const id = ask({ kind: "towels", note: "Two bath towels" });
  assert.deepEqual([find(id).number, find(id).department, find(id).state, find(id).roomNumber, find(id).hasTime, find(id).dueAt], ["GR-001", "housekeeping", "open", "101", false, Date.now() + 30 * MINUTE]);
  const { version } = find(id);
  after(MINUTE);
  act("takeRequest", id, {}, cleaner);
  assert.throws(() => act("takeRequest", id, {}, cleaner), { code: "ALREADY_YOURS" });
  assert.throws(() => desk.run("guestRequests.takeRequest", { requestId: id, version }), { code: "CHANGED" }, "the screen still showed that nobody had it");
  act("takeRequest", id);
  assert.equal(find(id).takenBy, "Person fd");
  after(MINUTE);
  act("finishRequest", id, {}, cleaner);
  const start = find(id).askedAt;
  assert.deepEqual(find(id).steps.map(({ kind, at: when, by }: any) => [kind, when - start, by]), [["taken", MINUTE, "Person ada"], ["taken", MINUTE, "Person fd"], ["done", 2 * MINUTE, "Person ada"]]);
  assert.deepEqual(open(), []);
  assert.throws(() => act("dropRequest", id, { reason: "No need" }), { code: "CHANGED" });
  const other = ask({ kind: "lost key" });
  assert.throws(() => act("finishRequest", other, {}, cleaner), { code: "NO_SUCH_REQUEST" });
  const sales = await hire("RSV", "sales");
  assert.throws(() => act("finishRequest", other, {}, atDesk(db, sales.personId, "RSV")), { code: "NOT_YOURS" });
  for (const input of [{ kind: "other" }, { kind: "wake-up" }, { kind: "laundry" }, { kind: "towels", laundry: [{ item: "Shirt", quantity: 1 }] }]) assert.throws(() => ask(input), /Say what|Write what/, input.kind);
  for (const sql of ["UPDATE guest_requests SET state = 'open'", "UPDATE guest_requests SET note = 'x'", "DELETE FROM guest_requests", "DELETE FROM guest_request_steps", "UPDATE guest_request_steps SET done_by = done_by"]) {
    assert.throws(() => db.prepare(sql).run(), /never changes|only added to/, sql);
  }
});

test("only managers set the laundry prices, each piece once", async () => {
  const { owner, front, db, ada } = await openForRequests();
  const { version, laundry } = (await front.read("settings/hotel")).body;
  const shirt = { item: "Shirt", priceKobo: 100_000 };
  assert.equal(laundry.prices.length, 2);
  assert.equal(await front.refused("settings.setLaundryPrices", { version, laundry: { prices: [shirt] } }), "NOT_ALLOWED");
  assert.equal(await owner.refused("settings.setLaundryPrices", { version, laundry: { prices: [shirt, { ...shirt, item: "shirt" }] } }), "LISTED_TWICE");
  assert.equal(await owner.refused("settings.setLaundryPrices", { version: version - 1, laundry: { prices: [shirt] } }), "CHANGED");
  assert.throws(() => atDesk(db, ada.personId, "HK").run("settings.setLaundryPrices", { version, laundry: { prices: [shirt] } }), { code: "NOT_YOURS" }, "the head of Housekeeping, who has the screen");
});

test("laundry goes on the bill once, when it is done, at the price the guest was told", async () => {
  const { ask, act, find, bookingId, laundryOn, owner, db, ada, own } = await openForRequests();
  const laundry = [{ item: "Shirt", quantity: 3 }, { item: "Dress", quantity: 1 }];
  const totalKobo = 450_000 + 33_750 + 333_333 + 25_000;
  assert.throws(() => ask({ kind: "laundry", laundry, totalKobo: 1 }), (err: any) => err.code === "PRICE_CHANGED" && err.details.totalKobo === totalKobo);
  assert.throws(() => ask({ kind: "laundry", laundry: [{ item: "Tent", quantity: 1 }] }), { code: "NO_SUCH_PIECE" });
  const id = ask({ kind: "laundry", laundry, totalKobo });
  const dropped = ask({ kind: "laundry", laundry, totalKobo });
  assert.deepEqual([find(id).totalKobo, laundryOn(bookingId)], [totalKobo, []]);
  const { version } = (await owner.read("settings/hotel")).body;
  await owner.do("settings.setLaundryPrices", { version, laundry: { prices: [{ item: "Shirt", priceKobo: 900_000 }] } });
  // The tax goes up while the clothes are out.
  db.prepare("UPDATE tax_codes SET rate_bp = 1000 WHERE kind = 'vat'").run();
  const before = own(bookingId).dueKobo;
  const shown = { requestId: id, version: find(id).version };
  const cleaner = atDesk(db, ada.personId, "HK");
  cleaner.run("guestRequests.finishRequest", shown);
  assert.throws(() => cleaner.run("guestRequests.finishRequest", shown), { code: "CHANGED" });
  act("dropRequest", dropped, { reason: "They washed it themselves" });
  assert.deepEqual(laundryOn(bookingId).map(({ description, quantity, amountKobo, vatKobo }) => [description, quantity, amountKobo, vatKobo]), [["Laundry: Dress", 1, 333_333, 25_000], ["Laundry: Shirt", 3, 450_000, 33_750]]);
  assert.deepEqual([own(bookingId).dueKobo - before, find(id).totalKobo], [totalKobo, totalKobo]);
  assert.throws(() => db.prepare("UPDATE laundry_pieces SET entry_id = NULL").run(), /charged once/);
  for (const sql of ["UPDATE laundry_pieces SET unit_kobo = 1", "UPDATE laundry_pieces SET quantity = 1", "DELETE FROM laundry_pieces"]) {
    assert.throws(() => db.prepare(`${sql} WHERE entry_id IS NULL`).run(), /never changes|only added to/, sql);
  }
});

test("at check-out what is open is closed, but laundry waits and goes on the closed bill", async () => {
  const { ask, act, find, bookingId, laundryOn, leaveEarly, payAll, own, checkOut, open } = await openForRequests();
  const laundry = ask({ kind: "laundry", laundry: [{ item: "Shirt", quantity: 1 }], totalKobo: 161_250 });
  const pillow = ask({ kind: "bedding" });
  const call = ask({ kind: "wake-up", time: "05:30" });
  leaveEarly(bookingId);
  if (own(bookingId).dueKobo > 0) payAll(bookingId);
  assert.deepEqual(checkOut(bookingId).openLaundry, [{ requestId: laundry, number: "GR-001", totalKobo: 161_250 }]);
  assert.deepEqual(open().map(({ id }) => id), [laundry]);
  for (const id of [pillow, call]) assert.deepEqual([find(id).state, find(id).steps.at(-1).note], ["not done", "The guest checked out"]);
  const before = own(bookingId).dueKobo;
  act("finishRequest", laundry);
  assert.deepEqual([laundryOn(bookingId)[0].description, own(bookingId).dueKobo - before], ["Laundry: Shirt, after check-out", 161_250]);
  assert.throws(() => ask({ kind: "towels" }), { code: "NO_GUEST" });
});

test("a cleaner can't drop laundry, which the guest pays for, but a supervisor and the desk can", async () => {
  const { ask, act, find, ada, db } = await openForRequests();
  const laundry = () => ask({ kind: "laundry", laundry: [{ item: "Shirt", quantity: 1 }], totalKobo: 161_250 });
  const as = (level: "Staff" | "Supervisor") => atDesk(db, ada.personId, "HK", level);
  const [one, two] = [laundry(), laundry()];
  const reason = { reason: "Nothing to wash" };
  act("takeRequest", one, {}, as("Staff"));
  assert.throws(() => act("dropRequest", one, reason, as("Staff")), { code: "NOT_YOURS" });
  assert.equal(find(one).state, "taken");
  act("dropRequest", one, reason, as("Supervisor"));
  act("dropRequest", two, reason);
  act("dropRequest", ask({ kind: "towels" }), reason, as("Staff"));
  assert.deepEqual([find(one).state, find(two).state], ["not done", "not done"]);
});

test("of two programs that finish one laundry, one puts it on the bill, every time; and one of two has a request", async () => {
  const { server, ask, find, bookingId, laundryOn, ada, ben } = await openForRequests();
  const programs = ["A", "B"].map((name) => startDesk("runCommands.ts", databaseIn(server.dataDir), name));
  await Promise.all(programs.map(({ answer }) => answer()));
  const both = async (n: number, name: string, id: string) => {
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    const input = { requestId: id, version: find(id).version };
    for (const i of n % 2 ? [0, 1] : [1, 0]) programs[i]!.tell(JSON.stringify({ name, input, by: [ada, ben][i]!.personId }));
    return (await answers).map((line) => JSON.parse(line).refused ?? "done").toSorted();
  };
  for (let n = 0; n < 20; n++) {
    const id = ask({ kind: "laundry", laundry: [{ item: "Shirt", quantity: 1 }], totalKobo: 161_250 });
    assert.deepEqual(await both(n, "guestRequests.takeRequest", id), ["CHANGED", "done"]);
    assert.deepEqual(await both(n, "guestRequests.finishRequest", id), ["CHANGED", "done"]);
    assert.equal(laundryOn(bookingId).length, n + 1);
  }
});

test("a cleaner sees what is for their rooms: the kind, how many and when, and no text that anyone typed", async () => {
  const { ask, give, ada, ben, desk, inHouse, run, see, bookingId, act } = await openForRequests();
  const { guestName } = see(bookingId);
  const other = await inHouse({ room: "102" });
  const mine = ask({ kind: "extra bed", quantity: 2, note: `Cot for ${guestName.toUpperCase()}, call 0803 555 1212, 2 pillows` });
  const laundry = ask({ kind: "laundry", laundry: [{ item: "Shirt", quantity: 1 }], totalKobo: 161_250 });
  ask({ kind: "wake-up", time: "05:30" });
  const theirs = run("guestRequests.addRequest", { bookingId: other, kind: "towels" }).requestId;
  const seenBy = async (who: typeof ada, read = "openRequests") => (await who.desk.read(`guestRequests/${read}`)).body.items as any[];
  const ids = async (who: typeof ada) => (await seenBy(who)).map(({ id }) => id).toSorted();
  assert.deepEqual(await ids(ada), [mine, laundry, theirs].toSorted(), "nobody has the rooms yet");
  give("101", ada.personId);
  give("102", ben.personId);
  assert.deepEqual([await ids(ada), await ids(ben)], [[mine, laundry].toSorted(), [theirs]]);
  const [bed, wash] = await seenBy(ada);
  assert.deepEqual([bed.roomNumber, bed.guestName, bed.bookingId, bed.note, bed.quantity], ["101", null, null, null, 2]);
  assert.deepEqual([wash.totalKobo, wash.laundry], [null, [{ item: "Shirt", quantity: 1 }]]);
  assert.equal(await ben.desk.refused("guestRequests.takeRequest", { requestId: mine, version: 1 }), "NO_SUCH_REQUEST");
  await ada.desk.do("guestRequests.takeRequest", { requestId: mine, version: 1 });
  give("101", ben.personId);
  assert.ok((await ids(ada)).includes(mine), "what they took stays theirs");
  act("dropRequest", mine, { reason: `${guestName} changed their mind` }, desk);
  const [closed] = await seenBy(ada, "closedRequests");
  assert.deepEqual([closed.id, closed.steps.at(-1).note], [mine, null]);
  const forBen = ask({ kind: "towels" });
  act("finishRequest", forBen);
  assert.deepEqual(await seenBy(ben, "closedRequests"), [], "what was done in their room is no work of theirs");
  assert.deepEqual((await ada.desk.read("guestRequests/wakeUps")).body.items, []);
  const texts = JSON.stringify([await seenBy(ada), await seenBy(ben)]);
  for (const word of [guestName, GUEST.phone, "Kobo\":1"]) assert.ok(!texts.includes(word), word);
});

test("what a guest asked for is in no audit line, event or message to central", async () => {
  const { front, bookingId, db } = await openForRequests();
  const { requestId } = await front.do("guestRequests.addRequest", { bookingId, kind: "diet", note: "No peanuts at all" });
  await front.do("guestRequests.dropRequest", { requestId, version: 1, reason: "Peanuts are fine" });
  for (const table of ["audit_log", "events", "outbox"]) assert.ok(!/peanuts/i.test(JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())), table);
});

test("a wake-up call is told at its time and when it is missed, and rings until someone answers for it", async () => {
  const { ask, calls, watch, act, find, night, db } = await openForRequests();
  at(0, "22:00");
  const id = ask({ kind: "wake-up", time: "05:30" });
  assert.equal(find(id).dueAt, timeOn(night(1), "05:30"));
  assert.equal(find(ask({ kind: "clean", time: "22:30" })).dueAt, timeOn(night(0), "22:30"));
  assert.throws(() => act("finishRequest", id), { code: "TOO_EARLY" }, "nobody ticks it off the evening before");
  assert.throws(() => act("noteNoAnswer", id), { code: "TOO_EARLY" });
  vi.setSystemTime(timeOn(night(1), "05:30") - 1);
  assert.deepEqual([calls(), await watch()], [[], []]);
  after(1);
  assert.deepEqual([await watch(), await watch()], [["due"], []]);
  assert.deepEqual(calls().map(({ requestId, isMissed, roomNumber }) => [requestId, isMissed, roomNumber]), [[id, false, "101"]]);
  act("noteNoAnswer", id);
  after(5 * MINUTE);
  assert.deepEqual([await watch(), await watch()], [["missed"], []]);
  assert.deepEqual([calls()[0].isMissed, calls()[0].noAnswers], [true, 1]);
  after(40 * 60 * MINUTE);
  assert.equal(calls().length, 1, "it never goes away by itself");
  act("finishRequest", id);
  assert.deepEqual([calls(), find(id).steps.map(({ kind }: any) => kind)], [[], ["no answer", "done"]]);
  assert.deepEqual(db.prepare("SELECT outcome FROM welfare_checks ORDER BY rowid").pluck().all(), ["no answer", "well"]);
  assert.throws(() => act("noteNoAnswer", ask({ kind: "towels" })), { code: "NOT_A_WAKE_UP" });
});

test("a wake-up call follows the guest to another room, also when they are not to be disturbed", async () => {
  const { ask, calls, moveTo, bookingId, desk, roomIds, night, watch, act } = await openForRequests();
  const id = ask({ kind: "wake-up", time: "23:30" });
  desk.run("housekeeping.setDoNotDisturb", { roomId: roomIds["101"], isOn: true });
  moveTo(bookingId, "102");
  vi.setSystemTime(timeOn(night(0), "23:30"));
  assert.deepEqual(await watch(), ["due"]);
  const [call] = calls();
  assert.deepEqual([call.requestId, call.roomNumber, call.isDoNotDisturb], [id, "102", true]);
  act("dropRequest", id, { reason: "They were up already" });
  assert.deepEqual(calls(), []);
});

test("no call is promised for after the guest has left", async () => {
  const { ask, open, desk, bookingId, night } = await openForRequests();
  vi.setSystemTime(timeOn(night(1), "05:30") + 31_000);
  const { dueAt } = desk.run("guestRequests.addRequest", { bookingId, kind: "wake-up", time: "05:30" });
  assert.equal(dueAt, timeOn(night(2), "05:30"), "said at once, because that time has just passed");
  at(3, "08:00");
  ask({ kind: "wake-up", time: "10:00" });
  assert.throws(() => ask({ kind: "wake-up", time: "07:00" }), { code: "AFTER_STAY" });
  at(4, "08:00");
  ask({ kind: "wake-up", time: "07:00" });
  assert.equal(open().length, 3, "someone who stays on too long can still be woken");
});
