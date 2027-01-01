// Guests who are not to be disturbed: that they are well, and who goes in.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import { immediateTransaction } from "../src/kernel/tx.ts";
import { watchGuests } from "../src/modules/housekeeping/watchGuests.ts";
import { atDesk } from "./desk.ts";
import { at, openForStays } from "./stayHotel.ts";
import { startDesk } from "./twoDesks.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const after = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
const SAW = "Knocked three times, no answer.";

/** A guest in room 101 who is not to be disturbed, and the people who look after that. */
async function openUndisturbed() {
  const hotel = await openForStays();
  const { server, hire, inHouse, roomIds, clean } = hotel;
  const { db } = server;
  const ada = await hire("HK", "ada");
  const ben = await hire("HK", "ben");
  const second = await hire("MGT", "second");
  const guard = await hire("SEC", "guard");
  db.prepare("UPDATE password_givers SET at = 0").run();
  const bookingId = await inHouse({ nights: 4 });
  const [cleaner, other, manager, boss] = [atDesk(db, ada.personId, "HK"), atDesk(db, ben.personId, "HK"), atDesk(db, second.personId), atDesk(db, hotel.ownerId)];
  const roomId = roomIds["101"]!;
  const turn = (isOn: boolean, until: number | null = null, who = other, reason = "The guest told me at the door") => who.run("housekeeping.setDoNotDisturb", { roomId, isOn, until, reason });
  turn(true);
  /** What the job did, as topics and records. */
  const watch = async () => {
    const told: string[] = [];
    await watchGuests.run({}, { db, now: Date.now(), save: (work: any) => immediateTransaction(db, () => work((change: any) => told.push(change.record))) } as never);
    return told;
  };
  const now = () => boss.read("housekeeping.doNotDisturb", {}).items[0];
  const check = (outcome: string, note = "") => cleaner.run("housekeeping.recordWelfareCheck", { roomId, outcome, note });
  const entry = () => boss.read("housekeeping.entries", {}).items[0];
  const ask = (reason = SAW) => cleaner.run("housekeeping.askToEnter", { roomId, why: "no answer", reason }).approvalId as string;
  const approve = (who = manager) => who.run("approvals.approve", { approvalId: entry().approvalId, note: "Go together" });
  const pair = [ada.personId, ben.personId];
  const goIn = (people = pair) => cleaner.run("housekeeping.goIn", { entryId: entry().id, people });
  const danger = () => cleaner.run("housekeeping.enterInDanger", { roomId });
  const record = (found = "well", people: string[] | null = null, who = cleaner) => who.run("housekeeping.recordEntry", { entryId: entry().id, people, found, note: "Asleep with music on" });
  const alerts = () => boss.read("housekeeping.alerts", {}).items.map(({ kind, roomNumber }: any) => `${kind} ${roomNumber}`);
  const approval = () => db.prepare("SELECT status FROM approvals ORDER BY rowid DESC LIMIT 1").pluck().get();
  const cleanIt = (name: string, input?: object) => clean(name, "101", other, input);
  return { ...hotel, db, ada, ben, second, guard, bookingId, roomId, cleaner, other, manager, boss, turn, watch, now, check, entry, ask, approve, pair, goIn, danger, record, alerts, approval, cleanIt };
}

test("nobody cleans or inspects while it is on, pressing again does not put off the check, and it ends at its time", async () => {
  const { turn, now, clean, boss, cleanIt, watch, roomIds, cleaner } = await openUndisturbed();
  const { since } = now();
  cleanIt("cleanAgain");
  assert.throws(() => cleanIt("startCleaning"), { code: "DO_NOT_DISTURB" });
  after(HOUR);
  const until = Date.now() + HOUR;
  turn(true, until);
  assert.deepEqual([now().since, now().until], [since, until]);
  assert.throws(() => turn(true, Date.now()), { code: "TIME_PASSED" });
  assert.throws(() => cleaner.run("housekeeping.setDoNotDisturb", { roomId: roomIds["102"], isOn: true }), { code: "NO_GUEST" });
  after(HOUR - 1);
  assert.deepEqual(await watch(), []);
  after(1);
  assert.equal(now(), undefined, "before the job runs");
  turn(true);
  assert.equal(now().since, since, "nobody saw the guest");
  turn(true, Date.now() + 1);
  after(1);
  assert.deepEqual(await watch(), ["doNotDisturb"]);
  const ends = boss.read("housekeeping.doNotDisturbLog", {}).items.map(({ endedBy, reason, endedAt }: any) => `${endedBy}, ${reason}, ${endedAt - until}`);
  assert.deepEqual(ends.toSorted(), ["Person ben, The guest told me at the door, -3600000", "Person ben, The guest told me at the door, 0", "null, null, 0", "null, null, 1"]);
  cleanIt("startCleaning");
  cleanIt("finishCleaning");
  turn(true);
  assert.throws(() => clean("inspectRoom", "101", boss, { failed: [] }), { code: "DO_NOT_DISTURB" });
});

test("after 24 hours without seeing the guest a check is due, everyone hears once, and only seeing them ends it", async () => {
  const { now, watch, check, alerts } = await openUndisturbed();
  after(24 * HOUR - 1);
  assert.deepEqual([now().isCheckDue, await watch(), alerts()], [false, [], []]);
  after(1);
  assert.deepEqual([now().isCheckDue, await watch(), await watch(), alerts()], [true, ["doNotDisturb"], [], ["check due 101"]]);
  assert.throws(() => check("no answer"), /Say what you did/);
  check("no answer", "Knocked twice");
  assert.equal(now().isCheckDue, true);
  check("left alone", "Spoke through the door");
  assert.deepEqual([now().isCheckDue, alerts()], [false, []]);
  assert.deepEqual(now().checks.map(({ outcome, by }: any) => [outcome, by]), [["left alone", "Person ada"], ["no answer", "Person ada"]]);
  after(24 * HOUR);
  assert.deepEqual(await watch(), ["doNotDisturb"], "the next day again");
  check("well");
  assert.equal(now().isCheckDue, false);
});

test("a manager says yes on their own screen, two people go in once, and what they found counts as a check", async () => {
  const { ask, approve, entry, goIn, record, manager, cleaner, front, frontId, owner, pair, now, run, hire, today } = await openUndisturbed();
  await owner.do("approvals.setApprovers", { department: "front-office", roles: [], people: [frontId] });
  const approvalId = ask();
  assert.throws(() => ask("Something new to say"), { code: "ALREADY_ASKED" });
  assert.equal(entry().state, "waiting");
  const shown = manager.read("approvals.waiting", {}).items.find((each: any) => each.id === approvalId);
  assert.deepEqual([shown.kind, shown.reason, shown.amountKobo, shown.folioId, shown.payerName, shown.department], ["room entry", SAW, null, null, null, null]);
  assert.ok(!JSON.stringify((await front.read("approvals/waiting")).body).includes(approvalId), "someone who decides about money does not see it");
  assert.equal(await front.refused("approvals.approve", { approvalId }), "NOT_YOURS");
  assert.throws(() => goIn(), { code: "NOT_APPROVED" });
  assert.equal(approve().status, "approved");
  assert.deepEqual([entry().state, entry().decidedBy, entry().decisionNote, entry().usableUntil], ["approved", "Person second", "Go together", Date.now() + 30 * MINUTE]);
  assert.throws(() => goIn([pair[0]!, pair[0]!]), /Two different people/);
  assert.throws(() => goIn([pair[0]!, "nobody"]), { code: "NO_SUCH_PERSON" });
  const gone = await hire("HK", "gone");
  await owner.do("people.markLeft", { personId: gone.personId, lastDay: today, reason: "Moved away" });
  assert.throws(() => goIn([pair[0]!, gone.personId]), { code: "NO_SUCH_PERSON" });
  assert.throws(() => record(), { code: "NOT_INSIDE" });
  goIn();
  assert.throws(() => goIn(), { code: "NOT_APPROVED" });
  after(HOUR);
  assert.equal(entry().state, "inside", "once inside, nothing runs out");
  record();
  assert.throws(() => record(), { code: "NOT_INSIDE" });
  const { state, people, found, needsReview } = entry();
  assert.deepEqual([state, people, found, needsReview], ["recorded", ["Person ada", "Person ben"], "well", false]);
  assert.equal(now().checks[0].outcome, "well");
  assert.throws(() => manager.run("housekeeping.reviewEntry", { entryId: entry().id }), { code: "NOTHING_TO_REVIEW" });
  // A question that waits is no reason to keep the books open.
  cleaner.run("housekeeping.askToEnter", { roomId: entry().roomId, why: "repair", reason: "Water comes through the ceiling" });
  at(1, "01:00");
  run("finance.closeDay", { day: today });
});

test("nobody decides on their own request, and after a no there must be something new to say", async () => {
  const { manager, boss, roomId, entry, cleaner, ask, second } = await openUndisturbed();
  const asks = (who: typeof manager, reason: string) => who.run("housekeeping.askToEnter", { roomId, why: "other", reason });
  const { approvalId } = asks(manager, SAW);
  assert.throws(() => manager.run("approvals.approve", { approvalId }));
  boss.run("approvals.decline", { approvalId, note: "Wait an hour" });
  assert.deepEqual([entry().state, entry().decisionNote], ["declined", "Wait an hour"]);
  assert.throws(() => ask(SAW), { code: "NOTHING_NEW" });
  await second.desk.do("approvals.askAgain", { approvalId, reason: "Still no answer after an hour" });
  assert.equal(entry().state, "waiting");
  cleaner.run("housekeeping.cancelEntry", { entryId: entry().id });
  assert.deepEqual([entry().state, entry().endedBecause], ["ended", "cancelled"]);
  assert.throws(() => cleaner.run("housekeeping.cancelEntry", { entryId: entry().id }), { code: "NOT_OPEN" });
});

test("managers hear again after 5 minutes, and an approval that nobody used ends after 30, job or no job", async () => {
  const { ask, approve, entry, goIn, watch, approval } = await openUndisturbed();
  ask();
  after(5 * MINUTE - 1);
  assert.deepEqual(await watch(), []);
  after(1);
  assert.deepEqual([await watch(), await watch()], [["roomEntry"], []]);
  assert.equal(entry().toldAgainAt, Date.now());
  approve();
  after(30 * MINUTE - 1);
  assert.deepEqual([await watch(), entry().state], [[], "approved"]);
  after(1);
  assert.throws(() => goIn(), { code: "NOT_APPROVED" });
  assert.equal(entry().state, "ended");
  assert.deepEqual(await watch(), ["roomEntry"]);
  assert.deepEqual([entry().endedBecause, approval()], ["unused", "approved"]);
  ask();
  approve();
  after(30 * MINUTE - 1);
  goIn();
});

test("a request ends with Do not disturb, a move and check-out, but staff who are inside still say what they found", async () => {
  const { ask, approve, entry, goIn, record, turn, moveTo, leaveEarly, checkOut, bookingId, approval, manager, now, roomNow, cleanIt, pair } = await openUndisturbed();
  const approvalId = ask();
  turn(false);
  assert.deepEqual([entry().state, entry().endedBecause, approval()], ["ended", "off", "withdrawn"]);
  assert.throws(() => manager.run("approvals.approve", { approvalId }), { code: "ALREADY_DECIDED" });
  turn(true);
  ask();
  approve();
  turn(false);
  turn(true);
  assert.throws(() => goIn(), { code: "NOT_APPROVED" });
  const { since } = now();
  after(MINUTE);
  ask();
  moveTo(bookingId, "102");
  assert.deepEqual([entry().endedBecause, now().roomNumber, now().since], ["moved", "102", since]);
  assert.equal(roomNow("101").cleaning, "dirty");
  cleanIt("startCleaning");
  moveTo(bookingId, "111");
  manager.run("housekeeping.askToEnter", { roomId: now().roomId, why: "repair", reason: SAW });
  assert.equal(entry().roomNumber, "111");
  manager.run("housekeeping.enterInDanger", { roomId: now().roomId });
  leaveEarly(bookingId);
  checkOut(bookingId);
  assert.equal(now(), undefined);
  assert.equal(entry().state, "inside");
  record("needs help", pair);
  assert.equal(entry().state, "recorded");
});

test("in danger staff go in first, also while a request waits, and a manager who took no part reviews it", async () => {
  const { ask, danger, entry, record, alerts, approval, pair, manager, boss, db, second, cleaner, ownerId } = await openUndisturbed();
  ask();
  danger();
  assert.deepEqual([approval(), entry().state, entry().inDanger, alerts()], ["withdrawn", "inside", true, ["danger 101"]]);
  assert.throws(() => danger(), { code: "ALREADY_INSIDE" });
  assert.throws(() => record("needs help"), { code: "PEOPLE_NEEDED" });
  assert.equal(entry().needsReview, true, "also while nobody has said what they found");
  record("needs help", [pair[0]!, second.personId]);
  assert.deepEqual([entry().needsReview, alerts()], [true, ["needs help 101"]]);
  const review = (who: typeof manager) => who.run("housekeeping.reviewEntry", { entryId: entry().id });
  assert.throws(() => review(manager), { code: "TOOK_PART" });
  assert.throws(() => review(cleaner), { code: "NOT_YOURS" });
  // Whoever gave the asker a password today may be the asker.
  db.prepare("INSERT INTO password_givers (person_id, given_by, at, is_new) VALUES (?, ?, ?, 0)").run(pair[0], ownerId, Date.now());
  assert.throws(() => review(boss), { code: "TOOK_PART" });
  db.prepare("UPDATE password_givers SET at = 0").run();
  review(boss);
  assert.deepEqual([entry().needsReview, entry().reviewedBy], [false, "Olu Ade"]);
  assert.throws(() => review(boss), { code: "NOTHING_TO_REVIEW" });
  after(24 * HOUR);
  assert.ok(!alerts().includes("needs help 101"));

  manager.run("housekeeping.enterInDanger", { roomId: entry().roomId });
  assert.deepEqual([entry().why, entry().saw, entry().approvalId], [null, null, null]);
  cleaner.run("housekeeping.recordEntry", { entryId: entry().id, people: pair, found: "nobody", note: "The bed is made" });
  assert.throws(() => review(manager), { code: "TOOK_PART" }, "who pressed the button without asking");

  ask();
  manager.run("housekeeping.enterInDanger", { roomId: entry().roomId });
  record("nobody", pair, boss);
  assert.throws(() => review(manager), { code: "TOOK_PART" }, "who pressed the button");
  assert.throws(() => review(boss), { code: "TOOK_PART" }, "who wrote it down");
});

test("a manager who goes in on their own yes is reviewed by another", async () => {
  const { ask, approve, goIn, record, entry, pair, second, manager, boss } = await openUndisturbed();
  ask();
  approve();
  goIn([second.personId, pair[1]!]);
  assert.equal(entry().needsReview, true);
  record();
  const review = (who: typeof manager) => who.run("housekeeping.reviewEntry", { entryId: entry().id });
  assert.throws(() => review(manager), { code: "TOOK_PART" });
  review(boss);
  assert.deepEqual([entry().needsReview, entry().state], [false, "recorded"]);
});

test("an entry in danger that nobody records stays in view until a manager who took no part closes it with a note", async () => {
  const { danger, entry, alerts, manager, boss, record, ask, db, roomId } = await openUndisturbed();
  manager.run("housekeeping.enterInDanger", { roomId });
  after(72 * HOUR);
  assert.deepEqual([entry().state, entry().needsReview, alerts().includes("danger 101")], ["inside", true, true]);
  const review = (who: typeof manager, note = "") => who.run("housekeeping.reviewEntry", { entryId: entry().id, note });
  assert.throws(() => review(manager, "All was well"), { code: "TOOK_PART" });
  assert.throws(() => review(boss), { code: "NOTE_NEEDED" });
  assert.throws(() => db.prepare("UPDATE room_entries SET reviewed_by = ?").run(boss.read("housekeeping.staff", {}).items.find(({ name }: any) => name === "Olu Ade").id), /CHECK/);
  review(boss, "I phoned the guest, who is well");
  assert.deepEqual([entry().state, entry().needsReview, entry().reviewNote, alerts().includes("danger 101")], ["not recorded", false, "I phoned the guest, who is well", false]);
  assert.throws(() => record("well", ["x", "y"]), { code: "NOT_INSIDE" });
  ask();
  danger();
});

test("whoever asked can't turn it off or make it end sooner without a yes, and the log names who does and why", async () => {
  const { ask, turn, cleaner, boss, entry, now, check } = await openUndisturbed();
  const offBy = (who: typeof cleaner, reason?: string) => turn(false, null, who, reason);
  const refused = (when: string) => {
    assert.throws(() => offBy(cleaner), { code: "ASKED_BY_THEM" }, when);
    assert.throws(() => turn(true, Date.now() + MINUTE, cleaner), { code: "ASKED_BY_THEM" }, `${when}, sooner`);
  };
  assert.throws(() => turn(false, null, cleaner, ""), { code: "REASON_NEEDED" });
  turn(true, Date.now() + 9 * HOUR);
  assert.throws(() => turn(true, Date.now() + HOUR, cleaner, ""), { code: "REASON_NEEDED" });
  turn(true, null, cleaner, "");
  ask();
  refused("while it waits");
  cleaner.run("housekeeping.cancelEntry", { entryId: entry().id });
  refused("after they took it back");
  offBy(boss);
  after(1);
  check("well");
  turn(true);
  boss.run("approvals.decline", { approvalId: ask("Knocked again, no answer"), note: "Wait an hour" });
  refused("after a no");
  offBy(boss, "The guest phoned the desk");
  const [ended] = boss.read("housekeeping.doNotDisturbLog", {}).items;
  assert.deepEqual([ended.roomNumber, ended.endedBy, ended.reason, ended.endedAt], ["101", "Olu Ade", "The guest phoned the desk", Date.now()]);
  turn(true);
  refused("when a colleague turned it off and on");
  offBy(boss);
  after(1);
  check("well");
  turn(true);
  assert.equal(now().since, Date.now());
  offBy(cleaner);
});

test("after a yes whoever asked may turn it off", async () => {
  const { ask, approve, turn, cleaner, now } = await openUndisturbed();
  ask();
  approve();
  turn(false, null, cleaner);
  assert.equal(now(), undefined);
});

test("turning it off and on does not hide a guest whom nobody has seen", async () => {
  const { turn, now, check, alerts, watch } = await openUndisturbed();
  const { since } = now();
  after(23 * HOUR);
  turn(false);
  check("no answer", "Knocked at the door");
  turn(true);
  assert.equal(now().since, since);
  after(23 * HOUR);
  assert.deepEqual([now().isCheckDue, alerts(), await watch()], [true, ["check due 101"], ["doNotDisturb"]]);
  turn(false);
  after(HOUR);
  check("well");
  turn(true);
  assert.deepEqual([now().since, now().isCheckDue], [Date.now(), false]);
});

test("of two programs that ask, decide, cancel and go in at once, exactly one result stands, every time", async () => {
  const { server, db, roomId, ada, ben, second, ownerId, entry, pair } = await openUndisturbed();
  const programs = ["A", "B"].map((name) => startDesk("runCommands.ts", databaseIn(server.dataDir), name));
  await Promise.all(programs.map(({ answer }) => answer()));
  type Order = [by: string, name: string, input: object];
  /** Whoever is asked first has a small lead, so they take turns. */
  async function both(n: number, ...orders: [Order, Order]): Promise<string[]> {
    const answers = Promise.all(programs.map(({ answer }) => answer()));
    for (const i of n % 2 ? [0, 1] : [1, 0]) {
      const [by, name, input] = orders[i]!;
      programs[i]!.tell(JSON.stringify({ by, name, input }));
    }
    return (await answers).map((line) => JSON.parse(line).refused ?? "done");
  }
  const ask = (personId: string, n: number): Order => [personId, "housekeeping.askToEnter", { roomId, why: "other", reason: `Round ${n} by ${personId}` }];
  const approve = (personId: string): Order => [personId, "approvals.approve", { approvalId: entry().approvalId }];
  const goIn = (): Order => [ada.personId, "housekeeping.goIn", { entryId: entry().id, people: pair }];
  const cancel = (): Order => [ben.personId, "housekeeping.cancelEntry", { entryId: entry().id }];
  const danger = (): Order => [ben.personId, "housekeeping.enterInDanger", { roomId }];
  const one = (answers: string[], ...refused: string[]) => {
    assert.equal(answers.filter((each) => each === "done").length, 1, answers.join());
    assert.ok(refused.includes(answers.find((each) => each !== "done")!), answers.join());
  };
  for (let n = 0; n < 24; n++) {
    one(await both(n, ask(ada.personId, n), ask(ben.personId, n)), "ALREADY_ASKED");
    if (n % 4 === 3) {
      // Either the yes came first and was taken back, or it came too late. Nobody can go in.
      const [approved, cancelled] = await both(n, approve(second.personId), cancel());
      assert.ok(cancelled === "done" && ["done", "ALREADY_DECIDED"].includes(approved!), `${approved} ${cancelled}`);
      assert.equal(entry().state, "ended");
      continue;
    }
    one(await both(n, approve(second.personId), approve(ownerId)), "ALREADY_DECIDED");
    if (n % 4 === 0) one(await both(n / 4, goIn(), goIn()), "NOT_APPROVED");
    if (n % 4 === 1) one(await both((n - 1) / 4, goIn(), cancel()), "NOT_APPROVED", "NOT_OPEN");
    if (n % 4 === 2) one(await both((n - 2) / 4, goIn(), danger()), "NOT_APPROVED", "ALREADY_INSIDE");
    if (entry().state !== "inside") continue;
    one(await both(n, ...[ada, ben].map(({ personId }): Order => [personId, "housekeeping.recordEntry", { entryId: entry().id, people: pair, found: "nobody", note: `Written by ${personId}` }]) as [Order, Order]), "NOT_INSIDE");
  }
  assert.equal(db.prepare("SELECT count(*) FROM room_entries").pluck().get(), 24);
});

test("the database keeps a finding as it was saved, and takes one review", async () => {
  const { ask, danger, record, pair, entry, db, second, boss, cleaner, roomId } = await openUndisturbed();
  ask();
  danger();
  record("needs help", pair);
  const { id } = entry();
  const sql = (set: string) => () => db.prepare(`UPDATE room_entries SET ${set} WHERE id = ?`).run(id);
  for (const set of ["found = 'well'", "note = 'Nothing'", `first_person = '${second.personId}'`, "recorded_at = 1", "version = 9", `reviewed_by = '${second.personId}', note = 'Nothing'`]) assert.throws(sql(set), /never changes/, set);
  assert.throws(sql(`reviewed_by = '${pair[0]}'`), /CHECK/);
  boss.run("housekeeping.reviewEntry", { entryId: id });
  assert.throws(sql(`reviewed_by = '${second.personId}'`), /reviewed once/);
  assert.throws(() => db.prepare("DELETE FROM room_entries").run(), /only added to/);
  cleaner.run("housekeeping.recordWelfareCheck", { roomId, outcome: "well" });
  for (const sql of ["UPDATE welfare_checks SET note = 'x'", "DELETE FROM welfare_checks"]) assert.throws(() => db.prepare(sql).run(), /only added to/, sql);
  assert.throws(() => db.prepare("UPDATE approvals SET folio_id = NULL").run(), /never changes/);
});

test("Security hears of it without a name, a cleaner sees only their own, and what was seen is not in the log or sent to central", async () => {
  const { guard, ben, ada, owner, db, roomId, pair, bookingId } = await openUndisturbed();
  const stream = await guard.desk.listen();
  await stream.next();
  await owner.do("housekeeping.askToEnter", { roomId, why: "no answer", reason: "Curtains shut since Monday" });
  const { entryId } = await ada.desk.do("housekeeping.enterInDanger", { roomId });
  let heard = await stream.next();
  while (heard!.data.topic !== "doNotDisturb") heard = await stream.next();
  const alerts = await guard.desk.read("housekeeping/alerts");
  assert.deepEqual([alerts.status, alerts.body.items.map(({ kind, roomNumber }: any) => [kind, roomNumber])], [200, [["danger", "101"]]]);
  assert.notEqual((await guard.desk.read("housekeeping/entries")).status, 200);
  const seenBy = async ({ desk }: typeof ben) => (await desk.read("housekeeping/entries")).body.items;
  assert.deepEqual(await seenBy(ben), []);
  const [own] = await seenBy(ada);
  assert.deepEqual([own.id, own.guestName], [entryId, null]);
  await ada.desk.do("housekeeping.recordEntry", { entryId, people: pair, found: "needs help", note: "Fell in the bathroom" });
  await ada.desk.do("housekeeping.recordWelfareCheck", { roomId, outcome: "no answer", note: "Taken to hospital" });
  await owner.do("housekeeping.setDoNotDisturb", { roomId, isOn: false, reason: "The family said to come in" });
  assert.equal((await seenBy(ben)).length, 1, "they went in");
  assert.equal((await owner.read("housekeeping/entries")).body.items[0].guestName, db.prepare("SELECT g.name FROM bookings b JOIN guests g ON g.id = b.guest_id WHERE b.id = ?").pluck().get(bookingId));
  for (const table of ["audit_log", "outbox", "events"]) {
    const text = JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all());
    for (const word of ["Curtains", "bathroom", "hospital", "needs help", "family"]) assert.ok(!text.includes(word), `${word} in ${table}`);
  }
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM outbox").all()).includes("roomEntry"));
});
