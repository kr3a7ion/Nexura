// Who may say yes, and what then happens.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { KEY_HEADER } from "@hms/contract/command";
import { test } from "vitest";
import { openForCorrections } from "./correctionHotel.ts";
import { Browser, OWNER } from "./hotel.ts";
import { VAT } from "./groupHotel.ts";
import { countRows } from "./testServer.ts";

const NIGHT = VAT(3_500_000);
const BIG = 1_000_000;

/** A bill with ₦21,500 on it, and a discount of ₦10,000 that waits. */
async function openWithRequest() {
  const hotel = await openForCorrections();
  const { stay, charge, discount } = hotel;
  const { bookingId, folioId } = await stay();
  await charge(folioId, 2_000_000);
  return { ...hotel, bookingId, folioId, approvalId: (await discount(folioId, BIG))! };
}

test("what was approved is what was asked, by its number, and a changed request is a new one", async () => {
  const { server, desk, manager, folioId, approvalId, discount, requests, waitingFor, moneyOf, ask, stay, pay } = await openWithRequest();
  const overpaid = async () => {
    const other = await stay();
    await pay(other.folioId, NIGHT + 5_000);
    return { folioId: other.folioId, amountKobo: 5_000, reason: "Paid too much" };
  };
  await ask("finance.askRefund", await overpaid(), manager);
  const [shown, ...others] = await waitingFor(manager);
  assert.deepEqual(others, [], "their own request is not theirs to decide");
  assert.deepEqual([shown!.number, shown!.kind, shown!.detail, shown!.reason, shown!.askedBy, shown!.payerName, shown!.folioNumber],
    ["APR-001", "discount", "₦10,000.00 off the bill", "Loyal guest", "Person rsv", "Ngozi Eze", "FO-2801"]);
  assert.deepEqual(server.db.prepare("SELECT command, input FROM approvals").raw().get(), ["finance.giveDiscount", JSON.stringify({ folioId, amountKobo: BIG, reason: "Loyal guest" })]);
  assert.deepEqual(await waitingFor(desk), [], "nobody else sees it as theirs to decide");

  // The desk asks for more while the manager looks at the first.
  const more = await discount(folioId, 2_000_000);
  assert.equal(await manager.refused("approvals.approve", { approvalId }), "ALREADY_DECIDED");
  assert.equal((await moneyOf(folioId))[0], NIGHT + VAT(2_000_000));
  assert.deepEqual((await requests(folioId)).map(({ number, status }) => [number, status]), [["APR-003", "waiting"], ["APR-001", "replaced"]]);
  await manager.do("approvals.approve", { approvalId: more });
  const told = (table: string, record: string) => server.db.prepare(`SELECT count(*) FROM ${table} WHERE ${record}`).pluck().get();
  assert.deepEqual([told("audit_log", "command = 'approvals.approve' AND record IN ('folioEntry', 'reduction')"), told("outbox", "record_type = 'reduction'")], [3, 1], "what it did is in the logs");
  assert.equal(told("audit_log", "record = 'approval' AND after LIKE '%\"replaced\"%'"), 1);
  assert.equal((await moneyOf(folioId))[0], NIGHT + VAT(2_000_000) - 2_000_000);
  assert.throws(() => server.db.prepare("UPDATE approvals SET status = 'declined'").run(), /decided once/);
  assert.throws(() => server.db.prepare("DELETE FROM approvals").run(), /only added to/);
  await discount(folioId, 100_000);
  assert.throws(() => server.db.prepare("UPDATE approvals SET amount_kobo = 1 WHERE status = 'waiting'").run(), /never changes/);
  assert.throws(() => server.db.prepare("UPDATE approvals SET status = 'approved', decided_by = asked_by WHERE status = 'waiting'").run(), /CHECK/);
});

test("approving twice, or two managers at once, does it once", async () => {
  const { server, manager, hire, approvalId, folioId, moneyOf } = await openWithRequest();
  const { desk: second } = await hire("MGT", "second");
  const twice = await Promise.all([1, 2, 3].map(() => manager.send("approvals.approve", { approvalId }, { [KEY_HEADER]: "one-press" })));
  assert.deepEqual(new Set(twice.map(({ body }) => body.status)), new Set(["approved"]));
  for (const answers of [await Promise.all([manager, second, manager, second].map((each) => each.refused("approvals.approve", { approvalId })))]) {
    assert.deepEqual(new Set(answers), new Set(["ALREADY_DECIDED"]));
  }
  assert.equal(await second.refused("approvals.decline", { approvalId, note: "Too much" }), "ALREADY_DECIDED");
  assert.equal(countRows(server.db, "reductions"), 1);
  assert.equal((await moneyOf(folioId))[0], NIGHT + VAT(2_000_000) - BIG);
});

test("what can't be done any more is kept as too late, with nothing half done", async () => {
  const { server, desk, manager, folioId, approvalId, ask, voidOf, approve, requests, moneyOf, stay, refund, pay, bookingId } = await openWithRequest();
  await approve(await ask("finance.voidCharge", await voidOf(folioId)));
  const rows = () => ["folio_entries", "reductions", "refunds", "payment_allocations"].map((table) => countRows(server.db, table));
  const before = rows();
  const answer = await manager.do("approvals.approve", { approvalId });
  assert.equal(answer.status, "too late");
  assert.deepEqual(rows(), before);
  const [, discount] = await requests(folioId);
  assert.deepEqual([discount!.status, discount!.note, discount!.decidedBy], ["too late", answer.note, "Person manager"]);
  assert.equal(await manager.refused("approvals.approve", { approvalId }), "ALREADY_DECIDED");

  // The guest spent the money before the refund was approved.
  const other = await stay();
  await pay(other.folioId, NIGHT + BIG);
  const back = await refund(other.folioId, BIG);
  await desk.do("finance.postCharge", { folioId: other.folioId, category: "Bar", description: "Wine", unitKobo: 10, totalKobo: 11 });
  assert.equal((await manager.do("approvals.approve", { approvalId: back })).status, "too late");
  assert.deepEqual(await moneyOf(other.folioId), [NIGHT + 11, NIGHT + BIG, 11 - BIG]);
  // Nothing that can't be done is asked at all.
  assert.equal(await desk.refused("finance.giveDiscount", { folioId, amountKobo: BIG, reason: "Loyal guest" }), "BELOW_ZERO");
  await desk.do("reservations.cancelBooking", { bookingId, reason: "Ill", keptKobo: 0 });
  assert.equal(await desk.refused("finance.giveDiscount", { folioId, amountKobo: 5, reason: "Loyal guest" }), "NOT_OPEN");
  assert.equal(server.db.prepare("SELECT last FROM counters WHERE name = 'approval'").pluck().get(), 3, "a refused one takes no number");
});

test("only managers and those a manager chose decide, and only a manager chooses", async () => {
  const { owner, desk, manager, finance, hire, folioId, approvalId, waitingFor, charge, discount } = await openWithRequest();
  const { desk: it, personId: itId } = await hire("IT");
  const { desk: front, personId: frontId } = await hire("FD");
  const set = { department: "front-office", roles: ["FIN"], people: [] as string[] };
  for (const each of [finance, front, it]) assert.equal(await each.refused("approvals.approve", { approvalId }), "NOT_YOURS");
  assert.equal(await finance.refused("approvals.decline", { approvalId, note: "Too much" }), "NOT_YOURS");
  assert.equal(await it.refused("approvals.setApprovers", { ...set, people: [itId] }), "NOT_YOURS");
  assert.equal(await front.refused("approvals.setApprovers", set), "NOT_ALLOWED");
  assert.equal(await owner.refused("approvals.setApprovers", { ...set, people: ["nobody"] }), "NO_SUCH_PERSON");
  assert.equal(await owner.refused("approvals.setApprovers", { ...set, department: "hr" }), "INVALID_INPUT");

  await owner.do("approvals.setApprovers", { ...set, people: [frontId] });
  assert.equal((await waitingFor(finance)).length, 1);
  assert.equal((await waitingFor(front)).length, 1);
  await front.do("approvals.approve", { approvalId });
  const { items } = (await owner.read("approvals/approvers")).body;
  assert.deepEqual(items[0], { department: "front-office", roles: ["MGT", "FIN"], people: [{ id: frontId, name: "Person fd" }] });
  // Finance decides for the front office now, and not on what Finance itself asks.
  await charge(folioId, 5_000_000);
  const theirs = await discount(folioId, BIG, finance);
  assert.equal(await front.refused("approvals.approve", { approvalId: theirs }), "NOT_YOURS");
  await owner.do("approvals.setApprovers", { ...set, roles: [], people: [] });
  assert.equal(await front.refused("approvals.approve", { approvalId: await discount(folioId, 600_000) }), "NOT_YOURS");
  assert.equal((await waitingFor(manager)).length, 1, "managers always can; the first was replaced");
});

/** The hotel, with a bill to give discounts on. `decide` lets one person ask and another approve, and says how that went. */
async function openWithPairs() {
  const hotel = await openForCorrections();
  const { server, stay, charge, discount } = hotel;
  const { folioId } = await stay();
  await charge(folioId, 90_000_000);
  const approve = async (approvalId: string | null, approver: Browser) => {
    const { status, body } = await approver.send("approvals.approve", { approvalId });
    return status === 200 ? "done" : body.error.code as string;
  };
  const decide = async (asker: Browser, approver: Browser) => approve(await discount(folioId, BIG, asker), approver);
  /** Someone else than the owner makes an account, and it is used at once. */
  const make = async (maker: Browser, role: string, username: string) => {
    const { personId, temporaryPassword } = await maker.do("people.createUser", { name: `Person ${username}`, username, role });
    const desk = new Browser(server);
    await signInWith(desk, username, temporaryPassword);
    return { desk, personId: personId as string };
  };
  const reset = async (by: Browser, whose: { desk: Browser; personId: string }, username: string) =>
    signInWith(whose.desk, username, (await by.do("people.resetPassword", { personId: whose.personId })).temporaryPassword);
  return { ...hotel, folioId, approve, decide, make, reset };
}

let passwords = 0;
async function signInWith(desk: Browser, username: string, temporaryPassword: string): Promise<void> {
  assert.equal((await desk.signIn(username, temporaryPassword)).status, 200);
  await desk.do("people.changePassword", { current: temporaryPassword, next: `palmoil-long-${++passwords}` });
}

test("nobody decides on their own request, also not as someone whose account they made or whose password they gave", async () => {
  const { owner, ownerId, desk, manager, decide, make, reset, aDayPasses, resetCode } = await openWithPairs();
  assert.equal(await decide(manager, manager), "SAME_PERSON");
  assert.equal(await decide(owner, manager), "SAME_PERSON", "however long ago the owner made this account");
  const third = await make(manager, "MGT", "third");
  aDayPasses();
  assert.equal(await decide(manager, third.desk), "SAME_PERSON");
  assert.equal(await decide(owner, third.desk), "SAME_PERSON", "through an account in between");
  assert.equal(await decide(third.desk, manager), "done", "a day later, or a hotel with one manager could approve nothing");
  await reset(owner, third, "third");
  aDayPasses();
  assert.equal(await decide(manager, third.desk), "SAME_PERSON", "a password from someone else does not undo who made it");

  // A manager gives another manager a new password, and could sign in as them until somebody else gives one.
  const fourth = await make(owner, "MGT", "fourth");
  aDayPasses();
  assert.equal(await decide(third.desk, fourth.desk), "done");
  await reset(third.desk, fourth, "fourth");
  assert.equal(await decide(third.desk, fourth.desk), "SAME_PERSON");
  assert.equal(await decide(manager, fourth.desk), "SAME_PERSON", "and through the account that did it");
  // As the fourth they make a fifth, and hide it: the fifth gives the fourth a password.
  const fifth = await make(fourth.desk, "MGT", "fifth");
  await reset(fifth.desk, fourth, "fourth");
  aDayPasses();
  assert.equal(await decide(third.desk, fifth.desk), "SAME_PERSON", "it counts who had the fourth's password when the fifth was made");
  await reset(owner, fourth, "fourth");
  aDayPasses();
  assert.equal(await decide(third.desk, fourth.desk), "done", "nobody else has the fourth's password now");

  // Someone resets the owner's password. The owner's own reset code ends that.
  await reset(manager, { desk: owner, personId: ownerId }, OWNER.username);
  aDayPasses();
  assert.equal(await decide(manager, owner), "SAME_PERSON");
  await owner.do("people.useResetCode", { username: OWNER.username, code: resetCode, password: "owner-long-2" });
  await owner.signIn(OWNER.username, "owner-long-2");
  assert.equal(await decide(manager, owner), "done");
  assert.equal(await decide(desk, owner), "done");
});

test("for a day after a password was given, one person can't be both who asks and who approves", async () => {
  const { server, owner, desk, manager, finance, folioId, discount, approve, decide, make, reset, aDayPasses, waitingFor } = await openWithPairs();
  // The owner makes a clerk and a manager, and asks as the one and approves as the other.
  const clerk = await make(owner, "FD", "clerk");
  const boss = await make(owner, "MGT", "boss");
  assert.equal(await decide(clerk.desk, boss.desk), "SAME_PERSON");
  assert.equal(await decide(clerk.desk, owner), "SAME_PERSON");
  assert.equal(await decide(clerk.desk, manager), "SAME_PERSON", "the owner made this manager too, long ago");
  assert.deepEqual(await waitingFor(boss.desk), [], "it is not shown as theirs to decide");
  // The owner makes an IT account, which makes a clerk.
  const it = await make(owner, "IT", "it");
  const second = await make(it.desk, "FD", "second");
  assert.equal(await decide(second.desk, owner), "SAME_PERSON");
  aDayPasses();
  assert.equal(await decide(clerk.desk, boss.desk), "done");
  // IT makes a clerk and someone in Finance, who may approve.
  await owner.do("approvals.setApprovers", { department: "front-office", roles: ["FIN"], people: [] });
  const third = await make(it.desk, "FD", "third");
  const money = await make(it.desk, "FIN", "money");
  assert.equal(await decide(third.desk, money.desk), "SAME_PERSON");

  // Everyday work goes on: the account comes from an IT that was there already, and nobody of these made it.
  assert.equal(await decide(third.desk, finance), "done");
  assert.equal(await decide(third.desk, owner), "done", "also in a hotel with one manager");
  const { personId: deskId } = (await desk.read("people/me")).body;
  await reset(owner, { desk, personId: deskId }, "rsv");
  assert.equal(await decide(desk, owner), "SAME_PERSON");
  // They asked as this clerk, and then the real one gets a new password from IT.
  const approvalId = await discount(folioId, BIG, desk);
  await reset(it.desk, { desk, personId: deskId }, "rsv");
  assert.equal(await approve(approvalId, owner), "SAME_PERSON", "it counts who could be signed in when it was asked");
  assert.equal(await decide(desk, owner), "done");
  assert.equal(server.db.prepare("SELECT count(*) FROM approvals WHERE status = 'approved' AND decided_by = asked_by").pluck().get(), 0);
});

test("the audit log alone shows which approvals could be by one person, the shortest time apart first", async () => {
  const { server, owner, manager, finance, decide, make, reset, aDayPasses } = await openWithPairs();
  const it = await make(owner, "IT", "it");
  const fake = await make(it.desk, "FD", "fake");
  const other = await make(manager, "FD", "other");
  aDayPasses();
  await owner.do("approvals.setApprovers", { department: "front-office", roles: ["FIN"], people: [] });
  assert.equal(await decide(fake.desk, owner), "done");
  // The owner made the account in Finance, and Finance did nothing for this clerk.
  assert.equal(await decide(other.desk, finance), "done");
  await reset(manager, fake, "fake");
  aDayPasses();
  assert.equal(await decide(fake.desk, manager), "done");
  const blueprint = fs.readFileSync(path.join(import.meta.dirname, "../../../docs/server/BLUEPRINT.md"), "utf8").replaceAll("\r\n", "\n");
  const query = /```sql\n(WITH RECURSIVE\n {2}given[^`]+)```/.exec(blueprint)![1]!;
  const found = server.db.prepare(query).all() as { number: string; asked: string; approved: string; both: string; hours: number }[];
  assert.deepEqual(found.map(({ number, asked, approved, both }) => [number, asked, approved, both]), [
    ["APR-003", "Person fake", "Person manager", "Person manager"],
    ["APR-001", "Person fake", OWNER.name, OWNER.name],
    ["APR-002", "Person other", "Person fin", OWNER.name],
  ]);
  assert.ok(found.every(({ hours }) => hours >= 0 && hours < 1), "by the log's own clock, which this test did not change");
});

test("whoever was chosen by name stops deciding when they get another role", async () => {
  const { server, owner, hire, approvalId, waitingFor } = await openWithRequest();
  const { desk: front, personId } = await hire("FD");
  const { personId: staysId } = await hire("FD", "stays");
  for (const department of ["front-office", "finance"]) await owner.do("approvals.setApprovers", { department, roles: ["FIN"], people: [personId, staysId] });
  assert.equal((await waitingFor(front)).length, 1);
  const chosen = async () => (await owner.read("approvals/approvers")).body.items
    .filter(({ people }: { people: object[] }) => people.length > 0).map(({ department, roles, people }: any) => [department, roles, people.map(({ id }: any) => id).toSorted()]);
  await owner.do("people.setRole", { personId, role: "FD" });
  assert.equal((await waitingFor(front)).length, 1, "the same role again");
  await owner.do("people.setRole", { personId, role: "RSV" });
  assert.equal(await front.refused("approvals.approve", { approvalId }), "NOT_YOURS");
  assert.deepEqual(await chosen(), [["front-office", ["MGT", "FIN"], [staysId]], ["finance", ["MGT", "FIN"], [staysId]]]);
  assert.equal(server.db.prepare("SELECT count(*) FROM audit_log WHERE command = 'people.setRole' AND record = 'approvers'").pluck().get(), 2);
  await owner.do("people.setRole", { personId, role: "FD" });
  assert.equal(await front.refused("approvals.approve", { approvalId }), "NOT_YOURS", "not by itself when they come back");
});

test("a request says that whoever asked has left, and can still be approved", async () => {
  const { owner, manager, hire, aDayPasses, stay, pay, refund, waitingFor, requests, approve, moneyOf } = await openForCorrections();
  const { desk: leaver, personId } = await hire("FD", "leaver");
  aDayPasses();
  const { folioId } = await stay();
  await pay(folioId, NIGHT + 5_000);
  const approvalId = await refund(folioId, 5_000, leaver);
  assert.equal((await waitingFor(manager))[0]!.askerLeftOn, null);
  await owner.do("people.markLeft", { personId, lastDay: "2026-01-31", reason: "Moved away" });
  assert.deepEqual((await waitingFor(manager)).map(({ askedBy, askerLeftOn }) => [askedBy, askerLeftOn]), [["Person leaver", "2026-01-31"]]);
  assert.equal((await requests(folioId))[0]!.askerLeftOn, "2026-01-31");
  assert.equal((await approve(approvalId)).status, "approved");
  assert.equal((await moneyOf(folioId))[2], 0);
});

test("two guests who are joined while a request waits keep it, and it is approved on the same bill", async () => {
  const { desk, manager, show, stay, bookingId, folioId, approvalId, waitingFor, approve, moneyOf, ask, rate, requests } = await openWithRequest();
  const other = await stay({ guest: { name: "Ngozi Eze-Obi", phone: "0809 999 9999" } });
  const rateId = await ask("reservations.changeRate", await rate(bookingId, 3_000_000));
  const [dropId, keepId] = [(await show(bookingId)).guestId, (await show(other.bookingId)).guestId];
  assert.notEqual(dropId, keepId);
  await desk.do("guests.mergeGuests", { keepId, dropId, reason: "Same person" });
  assert.deepEqual((await waitingFor(manager)).map(({ id, payerName }) => [id, payerName]), [approvalId, rateId].map((id) => [id, "Ngozi Eze-Obi"]));
  for (const id of [approvalId, rateId]) assert.deepEqual(await approve(id), { status: "approved", note: "" });
  assert.equal((await moneyOf(folioId))[0], VAT(3_000_000) + VAT(2_000_000) - BIG);
  assert.deepEqual([(await moneyOf(other.folioId))[0], await requests(other.folioId)], [NIGHT, []]);
});

test("a declined request says why, and can be sent again once, checked as a new one", async () => {
  const { server, owner, desk, manager, hire, folioId, approvalId, requests, moneyOf, ask, voidOf } = await openWithRequest();
  assert.equal(await manager.refused("approvals.decline", { approvalId, note: " " }), "INVALID_INPUT");
  assert.equal(await desk.refused("approvals.askAgain", { approvalId, reason: "Please" }), "ALREADY_ASKED", "it waits");
  await manager.do("approvals.decline", { approvalId, note: "Ask for the bill first" });
  const [declined] = await requests(folioId);
  assert.deepEqual([declined!.status, declined!.note], ["declined", "Ask for the bill first"]);
  assert.equal((await moneyOf(folioId))[0], NIGHT + VAT(2_000_000));

  const { desk: cleaner } = await hire("HK");
  assert.equal(await cleaner.refused("approvals.askAgain", { approvalId, reason: "Please" }), "NO_SUCH_REQUEST", "only who could have asked");
  const answers = await Promise.all([desk, owner].map((each) => each.send("approvals.askAgain", { approvalId, reason: "Guest showed the bill" })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409]);
  const [again] = await requests(folioId);
  assert.deepEqual([again!.number, again!.amountKobo, again!.reason, again!.status], ["APR-002", BIG, "Guest showed the bill", "waiting"]);
  await manager.do("approvals.decline", { approvalId: again!.id, note: "Still no" });
  // The bill has changed since.
  await manager.do("approvals.approve", { approvalId: await ask("finance.voidCharge", await voidOf(folioId)) });
  assert.equal(await desk.refused("approvals.askAgain", { approvalId, reason: "Once more" }), "BELOW_ZERO");
  assert.equal(countRows(server.db, "reductions"), 1);
});
