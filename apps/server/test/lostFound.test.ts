// What guests left behind.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import { atDesk } from "./desk.ts";
import { at, openForStays } from "./stayHotel.ts";
import { startDesk } from "./twoDesks.ts";

const DAY = 24 * 60 * 60_000;
const RECEIVER = { name: "Ngozi Eze", phone: "0803 999 8877" };
const CARD = { idType: "NIN", idLastFour: "4821" };

async function openForFinds() {
  const hotel = await openForStays();
  const { server, hire, read, frontId, roomIds, run } = hotel;
  const { db } = server;
  const ada = await hire("HK", "ada");
  const cleaner = atDesk(db, ada.personId, "HK", "Staff");
  const desk = atDesk(db, frontId, "FD");
  const log = (input: object = {}, who = cleaner) => who.run("housekeeping.logFoundItem", { description: "Black wallet", category: "personal", roomId: roomIds["101"], storage: "Front desk safe", ...input }).itemId as string;
  const find = (id: string) => read("housekeeping.foundItems", {}).items.find((each: any) => each.id === id);
  const does = (name: string, itemId: string, input: object = {}, who = desk) => who.run(`housekeeping.${name}FoundItem`, { itemId, ...input });
  hotel.aDayPasses();
  const guard = await hire("SEC", "guard");
  hotel.aDayPasses();
  const witness = atDesk(db, guard.personId, "SEC", "Staff");
  const waiting = (who = witness) => who.read("housekeeping.toWitness", {}).items as any[];
  const answers = (name: "confirm" | "decline", who = witness, askId = waiting(who)[0]?.askId) => who.run(`housekeeping.${name}FoundItem`, { askId });
  return { ...hotel, db, ada, cleaner, desk, log, find, does, manager: { run, read }, guard, witness, waiting, answers };
}

test("who found what, where and when, where it was kept, who took it out and who got it", async () => {
  const { log, find, does, guard, inHouse, checkOut, leaveEarly, see, read } = await openForFinds();
  const bookingId = await inHouse({ nights: 3 });
  const inside = log();
  leaveEarly(bookingId);
  checkOut(bookingId);
  vi.setSystemTime(Date.now() + 60_000);
  const foundAt = Date.now() - 30_000;
  const id = log({ foundBy: guard.personId, foundAt });
  for (const each of [inside, id]) assert.equal(find(each).bookingId, bookingId, "whoever had the room last");
  const { guestId } = see(bookingId);
  assert.equal(read("housekeeping.keptForGuest", { guestId }).items.length, 2);
  does("move", id, { storage: "Manager safe" });
  does("return", id, { ...RECEIVER, ...CARD });
  const item = find(id);
  assert.deepEqual([item.number, item.roomNumber, item.foundBy, item.foundAt, item.loggedBy, item.state, item.storage], ["LF-0002", "101", "Person guard", foundAt, "Person ada", "returned", "Manager safe"]);
  assert.deepEqual(item.steps.map(({ kind, by, to }: any) => [kind, by, to?.name, to?.idLastFour]), [["kept", "Person ada", undefined, undefined], ["kept", "Person fd", undefined, undefined], ["returned", "Person fd", "Ngozi Eze", "4821"]]);
  for (const [name, input] of [["move", { storage: "Shelf" }], ["return", { ...RECEIVER, ...CARD }], ["send", { ...RECEIVER, address: "12 Allen Avenue, Ikeja" }], ["throwAway", { reason: "Old" }]] as const) {
    assert.throws(() => does(name, id, input), { code: "ALREADY_GONE" }, name);
  }
  does("send", inside, { ...RECEIVER, address: "12 Allen Avenue, Ikeja" });
  assert.deepEqual(read("housekeeping.keptForGuest", { guestId }).items, []);
  assert.equal(read("housekeeping.foundItems", { state: "sent" }).items.length, 1);
  assert.equal(find(log({ roomId: null, area: "Lobby" })).guestName, null);
  assert.throws(() => log({ area: "Lobby" }), /in which room/);
  assert.throws(() => log({ roomId: "none" }), { code: "NO_SUCH_ROOM" });
  assert.throws(() => log({ foundBy: "nobody" }), { code: "NO_SUCH_PERSON" });
  assert.throws(() => log({ foundAt: Date.now() + 1 }), { code: "NOT_YET" });
});

test("a valuable leaves only when the witness says on their own account that they see it", async () => {
  const { log, find, does, guard, desk, ada, witness, waiting, answers, frontId, db } = await openForFinds();
  const ring = log({ category: "jewellery", description: "Gold ring" });
  const giving = { ...RECEIVER, ...CARD, witnessId: guard.personId };
  for (const [name, input] of [["return", { ...RECEIVER, ...CARD }], ["move", { storage: "Shelf" }], ["send", { ...RECEIVER, address: "12 Allen Avenue, Ikeja" }]] as const) {
    assert.throws(() => does(name, ring, input), { code: "WITNESS_NEEDED" }, name);
  }
  for (const witnessId of [frontId, "nobody", ada.personId]) assert.throws(() => does("return", ring, { ...giving, witnessId }), { code: "WRONG_WITNESS" });
  assert.deepEqual(does("return", ring, giving), { isWaiting: true });
  assert.deepEqual([find(ring).state, find(ring).waiting.witness, find(ring).steps.length], ["kept", "Person guard", 1], "nothing is done yet");
  const [{ askId, ...asked }] = waiting();
  assert.deepEqual([asked.itemNumber, asked.description, asked.kind, asked.askedBy, asked.name], ["LF-0001", "Gold ring", "returned", "Person fd", RECEIVER.name]);
  assert.throws(() => answers("confirm", desk, askId), { code: "NOT_WAITING" }, "the one who asked can't answer");

  answers("decline");
  assert.deepEqual([find(ring).state, find(ring).waiting], ["kept", null]);
  does("return", ring, giving);
  vi.setSystemTime(Date.now() + 30 * 60_000);
  assert.throws(() => answers("confirm", witness, db.prepare("SELECT id FROM found_item_asks WHERE status = 'waiting'").pluck().get() as string), { code: "NOT_WAITING" }, "half an hour later nobody stands there");
  does("move", ring, { storage: "Manager safe", witnessId: guard.personId });
  does("return", ring, giving);
  assert.equal(waiting().length, 1, "the last one asked for counts");
  answers("confirm");
  const { kind, by, witness: seenBy, to } = find(ring).steps.at(-1);
  assert.deepEqual([kind, by, seenBy, to.name, find(ring).storage], ["returned", "Person fd", "Person guard", RECEIVER.name, "Front desk safe"]);
  for (const sql of ["UPDATE found_item_asks SET status = 'waiting', ended_at = NULL", "UPDATE found_item_asks SET witness = 'x'", "DELETE FROM found_item_asks"]) {
    assert.throws(() => db.prepare(sql).run(), /answers once|never changes|only added to/, sql);
  }
});

test("an account or password from whoever asks makes no witness, also when it is given while the witness is asked", async () => {
  const { log, does, answers, manager, find, guard, hire, owner, ownerId, frontId, db, desk } = await openForFinds();
  const ring = log({ category: "jewellery" });
  const giving = { ...RECEIVER, ...CARD, witnessId: guard.personId };
  assert.throws(() => does("return", ring, giving, manager), { code: "WRONG_WITNESS" }, "the owner made the guard's account");
  does("return", ring, giving);
  db.prepare("INSERT INTO password_givers (person_id, given_by, at, is_new) VALUES (?, ?, ?, 0)").run(guard.personId, frontId, Date.now());
  assert.throws(() => answers("confirm"), { code: "WRONG_WITNESS" });
  assert.equal(find(ring).state, "kept");
  // The owner watches what the desk does. That works in a hotel where the owner made every account.
  does("return", ring, { ...giving, witnessId: ownerId }, desk);
  const { items } = (await owner.read("housekeeping/toWitness")).body;
  assert.equal(items.length, 1);
  const other = await hire("SEC", "other");
  assert.equal(await other.desk.refused("housekeeping.confirmFoundItem", { askId: items[0].askId }), "NOT_WAITING");
  await owner.do("housekeeping.confirmFoundItem", { askId: items[0].askId });
  assert.equal(find(ring).state, "returned");
});

test("what is valuable is not up to whoever logs it", async () => {
  const { log, find, does, cleaner, desk, guard, answers, manager, db } = await openForFinds();
  for (const category of ["electronics", "documents", "money", "valuables", "jewellery"]) assert.equal(find(log({ category })).isValuable, true, category);
  const ring = log({ category: "clothing" });
  const value = (itemId: string, isValuable: boolean, who = desk) => who.run("housekeeping.setFoundItemValue", { itemId, isValuable, reason: "It is gold" });
  assert.equal(find(ring).isValuable, false);
  value(ring, true, cleaner);
  assert.throws(() => does("return", ring, { ...RECEIVER, ...CARD }), { code: "WITNESS_NEEDED" });
  for (const who of [cleaner, desk]) assert.throws(() => value(ring, false, who), { code: "MANAGER_NEEDED" });
  value(ring, false, manager);
  assert.throws(() => does("return", ring, { ...RECEIVER, ...CARD }, manager), { code: "WITNESS_NEEDED" }, "the manager would do it alone");
  const own = log({ category: "clothing" }, desk);
  assert.throws(() => does("return", own, { ...RECEIVER, ...CARD }), { code: "WITNESS_NEEDED" }, "logged and given out by one person");
  assert.deepEqual(does("move", own, { storage: "Shelf" }), { isWaiting: false });
  does("return", own, { ...RECEIVER, ...CARD, witnessId: guard.personId });
  answers("confirm");
  assert.throws(() => value(own, true), { code: "ALREADY_GONE" });
  for (const sql of ["UPDATE found_item_values SET is_valuable = 0", "DELETE FROM found_item_values"]) assert.throws(() => db.prepare(sql).run(), /only added to/, sql);
});

test("only a manager throws a valuable away", async () => {
  const { log, find, does, guard, answers, db, hire, aDayPasses } = await openForFinds();
  const second = await hire("MGT", "second");
  aDayPasses();
  const purse = log({ isValuable: true });
  vi.setSystemTime(Date.now() + 30 * DAY);
  const away = { reason: "Given to the police", witnessId: guard.personId };
  assert.throws(() => does("throwAway", purse, away), { code: "MANAGER_NEEDED" });
  does("throwAway", purse, away, atDesk(db, second.personId));
  answers("confirm");
  assert.equal(find(purse).steps.at(-1).reason, "Given to the police");
});

test("a thing belongs to whoever had that room then, also after they moved", async () => {
  const { log, find, inHouse, checkOut, leaveEarly, moveTo, setCleaning, roomIds } = await openForFinds();
  const before = await inHouse({ nights: 3 });
  leaveEarly(before);
  checkOut(before);
  setCleaning("101", "inspected");
  vi.setSystemTime(Date.now() + 60_000);
  const moved = await inHouse({ nights: 3 });
  vi.setSystemTime(Date.now() + 60_000);
  moveTo(moved, "102");
  assert.equal(find(log({ category: "documents" })).bookingId, moved, "on the day they came");
  assert.equal(find(log({ foundAt: Date.now() - 90_000 })).bookingId, before, "found before the next guest came");
  at(1, "10:00");
  moveTo(moved, "110");
  assert.equal(find(log({ roomId: null, area: "Lobby" })).bookingId, null);
  assert.equal(find(log({ roomId: roomIds["102"] })).bookingId, moved, "after a night");
});

test("nothing is thrown away before it was in the book for 30 days", async () => {
  const { log, find, does } = await openForFinds();
  const id = log({ foundAt: Date.now() - 40 * DAY });
  vi.setSystemTime(Date.now() + 30 * DAY - 1);
  assert.throws(() => does("throwAway", id, { reason: "Nobody asked" }), { code: "TOO_EARLY" });
  vi.setSystemTime(Date.now() + 1);
  does("throwAway", id, { reason: "Nobody asked" });
  assert.equal(find(id).state, "thrown away");
});

test("a cleaner logs what they find, but does not hand it out, and sees no name, phone or address", async () => {
  const { log, does, ada, cleaner, inHouse, see, front, db, desk, guard } = await openForFinds();
  const bookingId = await inHouse();
  const id = log();
  const theirs = log({}, desk);
  for (const [name, input] of [["move", { storage: "Shelf" }], ["return", { ...RECEIVER, ...CARD }], ["throwAway", { reason: "Old" }]] as const) {
    assert.throws(() => does(name, id, input, cleaner), { code: "NOT_YOURS" }, name);
  }
  await front.do("housekeeping.returnFoundItem", { itemId: id, ...RECEIVER, ...CARD });
  await front.do("housekeeping.returnFoundItem", { itemId: theirs, ...RECEIVER, ...CARD, witnessId: guard.personId });
  const { status, body } = await ada.desk.read("housekeeping/foundItems");
  assert.equal(status, 200);
  assert.deepEqual(body.items.map((item: any) => item.id), [id], `not ${theirs}, which someone else logged`);
  const text = JSON.stringify(body);
  for (const word of [see(bookingId).guestName, bookingId, RECEIVER.name, RECEIVER.phone, `"${CARD.idLastFour}"`]) assert.ok(!text.includes(word), word);
  assert.match(text, /returned/);
  const kept = ["audit_log", "events", "outbox", "idempotency_keys"].map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join();
  for (const word of [RECEIVER.name, RECEIVER.phone]) assert.ok(!kept.includes(word), word);
});

test("the database keeps every item and step, and nothing comes after the end", async () => {
  const { log, does, db } = await openForFinds();
  const id = log();
  does("return", id, { ...RECEIVER, ...CARD });
  for (const table of ["found_items", "found_item_steps"]) for (const sql of [`UPDATE ${table} SET id = 'x'`, `DELETE FROM ${table}`]) assert.throws(() => db.prepare(sql).run(), /only added to/, sql);
  assert.throws(() => db.prepare("INSERT INTO found_item_steps (id, item_id, kind, done_at, done_by, storage) SELECT 'x', item_id, 'kept', 0, done_by, 'Shelf' FROM found_item_steps LIMIT 1").run(), /no longer here/);
});

test("of two programs that give out one item, one does, every time", async () => {
  const { server, log, find, frontId, ownerId } = await openForFinds();
  const programs = ["A", "B"].map((name) => startDesk("runCommands.ts", databaseIn(server.dataDir), name));
  await Promise.all(programs.map(({ answer }) => answer()));
  for (let n = 0; n < 20; n++) {
    const itemId = log();
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) programs[i]!.tell(JSON.stringify({ name: "housekeeping.returnFoundItem", input: { itemId, ...RECEIVER, ...CARD }, by: [frontId, ownerId][i] }));
    assert.deepEqual((await answers).map((line) => JSON.parse(line).refused ?? "done").toSorted(), ["ALREADY_GONE", "done"]);
    assert.equal(find(itemId).steps.length, 2);
  }
});
