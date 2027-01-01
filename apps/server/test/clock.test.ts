// The clock of the server computer is wrong, or the server was off.
import assert from "node:assert/strict";
import { commands } from "@hms/contract/commands";
import { onTestFinished, test } from "vitest";
import { calendarDay, hotelDay, timeOn } from "../src/kernel/businessDate.ts";
import { openClock } from "../src/kernel/clock.ts";
import { Browser, OWNER } from "./hotel.ts";
import { openForStays } from "./stayHotel.ts";
import { newDatabase } from "./newDatabase.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { startTestServer, type TestServer } from "./testServer.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const TWO_YEARS = 730 * DAY;

/** A hotel where much depends on the time, on a computer whose clock a test can set. It is 15:00 on night(0). */
async function openWithClock() {
  const hotel = await openForStays();
  const { owner, night, reserve, holdGroup, deluxe, roomIds, hire, desk, own, arriving, form } = hotel;
  await holdGroup({ arrival: night(20), cutoff: night(10) });
  const waiting = { name: "Bisi Alao", phone: "0803 777 1212", roomTypeId: deluxe, arrival: night(1), nights: 1, source: "Phone" };
  const { entryId } = await desk.do("reservations.addToWaitlist", waiting);
  await desk.do("reservations.offerRoom", { entryId, version: 1, hours: 48 });
  await owner.do("property.closeRoom", { roomId: roomIds["119"], from: night(0), until: night(1), reason: "No water" });
  const clerk = await hire("FD", "clerk");

  // What the screens had on them.
  const { bookingId } = await reserve();
  const checkIn = arriving(bookingId);
  const later = (await reserve({ arrival: night(6) })).bookingId;
  const { id: folioId, dueKobo } = own(later);
  const payment = { folioId, dueKobo, payments: [{ amountKobo: dueKobo, method: "cash" }] };
  const booking = await form({ arrival: night(8) });
  const { quote } = (await desk.read(`reservations/rateQuote?bookingId=${later}&rateKobo=100000`)).body;
  const { approvalId } = await desk.do("reservations.changeRate", { bookingId: later, rateKobo: 100_000, totalKobo: quote.totalKobo, reason: "Agreed by phone" });
  assert.ok(approvalId);

  const start = Date.now();
  let passed = 0;
  let wrongBy = 0;
  let server: TestServer = hotel.server;
  const pc = {
    /** Time goes by. */
    pass(ms: number) { passed += ms; },
    /** Someone sets the clock this far from the right time. */
    set(ms: number) { wrongBy = ms; },
    shows: () => start + passed + wrongBy,
  };
  /** Starts the server, after it was off for a while. Every browser still has its cookies. */
  async function restart(offFor = 0) {
    await server.stop();
    pc.pass(offFor);
    server = await startTestServer(server.dataDir, { ...quickParts, clock: (db) => openClock(db, { pcTime: pc.shows, running: () => passed }) });
    const again = (browser: Browser) => Object.assign(new Browser(server), { cookies: browser.cookies });
    const { db } = server;

    /** Runs every job, as if each were due. */
    async function runJobs() {
      db.prepare("UPDATE jobs SET run_at = 0").run();
      const left = db.prepare("SELECT count(*) FROM jobs WHERE run_at = 0").pluck();
      for (let tries = 0; tries < 200 && left.get() !== 0; tries++) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(left.get(), 0, "the jobs ran");
    }
    /** What a wrong clock would take away, or add. */
    const kept = () => db.prepare(`
      SELECT (SELECT count(*) FROM group_rooms WHERE released_at IS NULL) AS held, (SELECT count(*) FROM offered_nights) AS offered,
        (SELECT count(*) FROM closed_nights) AS closed, (SELECT count(*) FROM idempotency_keys) AS answers, (SELECT count(*) FROM sessions) AS sessions,
        (SELECT count(*) FROM events) AS events`).get() as Record<string, number>;
    return { db, runJobs, kept, owner: again(owner), front: again(clerk.desk), desk: again(desk) };
  }
  const started = await restart();
  await started.runJobs();
  return { ...started, pc, restart, clerk, night, checkIn, payment, booking, approvalId };
}

const clockOf = async (browser: Browser) => (await browser.read("it/clock")).body as { isSure: boolean; isDaySure: boolean; now: number; pcTime: number };
/** Answers the warning on the screen. */
const confirming = async (browser: Browser, password: string) => ({ pcTime: (await clockOf(browser)).pcTime, password });

test("two years ahead or a day back while the server runs: nothing is removed, released or extended, and all work goes on", async () => {
  const { db, pc, runJobs, kept, owner, front, desk, clerk, night, checkIn, payment, booking, approvalId } = await openWithClock();
  const before = kept();
  assert.ok(Object.values(before).every((count) => count > 0), JSON.stringify(before));
  const { now } = await clockOf(front);
  const stream = await owner.listen();
  await stream.next(); // where the stream starts

  pc.set(TWO_YEARS);
  pc.pass(30 * MINUTE);
  await runJobs();
  assert.deepEqual(await clockOf(front), { isSure: false, isDaySure: true, now: now + 30 * MINUTE, pcTime: now + 30 * MINUTE + TWO_YEARS });
  const heard = (await stream.next())!;
  assert.deepEqual([heard.data.topic, heard.data.record], ["hotel", "clock"], "every screen hears of it");
  assert.deepEqual(kept(), { ...before, events: before.events! + 1 });

  assert.equal((await owner.do("approvals.approve", { approvalId })).status, "approved", "the day to decide is not over");
  await front.do("frontOffice.checkIn", checkIn);
  const until = db.prepare("SELECT max(valid_until) FROM door_keys WHERE booking_id = ?").pluck().get(checkIn.bookingId);
  assert.equal(until, timeOn(night(1), "11:00"), "the key ends with the stay");
  assert.equal(db.prepare("SELECT max(created_at) FROM payments").pluck().get(), now + 30 * MINUTE);

  pc.set(-DAY);
  await runJobs();
  assert.deepEqual(kept().held, before.held);
  await desk.do("reservations.createBooking", booking);
  assert.equal(await front.refused("finance.takePayment", payment), "BILL_CHANGED", "the new rate counts");

  // The next morning. By the computer the guest leaves on the day they came, or two years late.
  for (const wrong of [-DAY, TWO_YEARS]) {
    pc.set(wrong);
    await runJobs();
  }
  pc.pass(19 * HOUR);
  assert.equal((await front.signIn(clerk.username, clerk.password)).status, 200);
  await front.do("frontOffice.checkOut", { bookingId: checkIn.bookingId });
});

test("with a wrong clock no Do not disturb ends early, no check falls due and no approval to enter runs out, but real time counts", async () => {
  const { db, pc, runJobs, front, owner, checkIn } = await openWithClock();
  await front.do("frontOffice.checkIn", checkIn);
  const { roomId } = checkIn;
  const { now } = await clockOf(front);
  await front.do("housekeeping.setDoNotDisturb", { roomId, isOn: true, until: now + 30 * HOUR });
  db.prepare("UPDATE password_givers SET at = 0").run();
  const { approvalId } = await front.do("housekeeping.askToEnter", { roomId, why: "no answer", reason: "Knocked three times" });
  await owner.do("approvals.approve", { approvalId });
  const look = () => db.prepare(`
    SELECT (SELECT count(*) FROM do_not_disturb WHERE ended_at IS NULL) AS isOn, (SELECT count(*) FROM do_not_disturb WHERE ended_at IS NULL AND told_at IS NOT NULL) AS isTold, (SELECT ended_because FROM room_entries) AS ended`).get();
  for (const wrong of [TWO_YEARS, -DAY]) {
    pc.set(wrong);
    pc.pass(10 * MINUTE);
    await runJobs();
    assert.deepEqual(look(), { isOn: 1, isTold: 0, ended: null }, `${wrong}`);
  }
  pc.pass(10 * MINUTE);
  await runJobs();
  assert.deepEqual(look(), { isOn: 1, isTold: 0, ended: "unused" });
  pc.pass(23 * HOUR + 30 * MINUTE);
  await runJobs();
  assert.deepEqual(look(), { isOn: 1, isTold: 1, ended: "unused" });
  pc.pass(6 * HOUR);
  await runJobs();
  assert.deepEqual(look(), { isOn: 0, isTold: 0, ended: "unused" });
});

test("a clock that is put right is believed at once, and a small correction is no doubt", async () => {
  const { db, pc, runJobs, owner, front, clerk } = await openWithClock();
  for (const small of [-9 * MINUTE, 0, 15 * HOUR]) {
    pc.set(small);
    assert.equal((await clockOf(front)).isSure, true, `${small / MINUTE} minutes`);
  }
  assert.equal(await front.refused("it.confirmClock", await confirming(front, clerk.password)), "NOT_IN_DOUBT");

  pc.set(TWO_YEARS);
  await runJobs();
  pc.set(15 * HOUR);
  await runJobs();
  const { isSure, now, pcTime } = await clockOf(front);
  assert.deepEqual([isSure, now], [true, pcTime]);
  const states = db.prepare("SELECT after FROM audit_log WHERE record = 'clock' ORDER BY rowid").pluck().all() as string[];
  assert.deepEqual(states.map((after) => JSON.parse(after).isSure), [true, false, true], "the log keeps the jump, the doubt and its end");
  assert.equal(await owner.refused("it.confirmClock", { pcTime, password: OWNER.password }), "NOT_IN_DOUBT");
});

test("small jumps don't add up: a day in all is believed, each jump is in the audit log, and nothing is released", async () => {
  const { db, pc, runJobs, kept, front } = await openWithClock();
  const before = kept();
  pc.set(23 * HOUR);
  await runJobs();
  for (let days = 2; days <= 25; days++) {
    pc.set(days * 23 * HOUR);
    await clockOf(front);
  }
  await runJobs();
  assert.deepEqual([kept().held, kept().offered], [before.held, before.offered]);
  assert.ok(kept().closed! <= before.closed! + 1, "no more than the day that was believed");
  const lines = db.prepare("SELECT before, after FROM audit_log WHERE record = 'clock' ORDER BY n").all() as { before: string | null; after: string }[];
  const [jump, doubt] = lines.map(({ before, after }) => ({ from: before && JSON.parse(before).now, ...JSON.parse(after) }));
  assert.deepEqual([lines.length, jump.pcTime - jump.from, jump.isSure, doubt.isSure], [2, 23 * HOUR, true, false]);
});

/** A clock alone, on a computer with these two readings. */
function clockAlone() {
  const db = newDatabase(tempDir());
  onTestFinished(() => { db.close(); });
  const pc = { time: Date.parse("2026-06-24T14:00:00Z"), running: 0 };
  return { pc, clock: openClock(db, { pcTime: () => pc.time, running: () => pc.running }) };
}

test("steps too small to notice add up to a day at most, and are in the log", () => {
  const { pc, clock } = clockAlone();
  let steps = 0;
  while (clock.read().isSure) {
    pc.time += 9 * MINUTE;
    steps++;
  }
  assert.equal(steps, Math.floor(DAY / (9 * MINUTE)) + 1);
  const jumps = clock.takeJumps();
  assert.equal(jumps.reduce((sum, { from, to }) => sum + to - from, 0), DAY);
  assert.deepEqual(clock.takeJumps(), []);
});

test("three years of a computer that drifts and is put right each week are no doubt, and no jump", () => {
  for (const drift of [-1e-4, 1e-4]) {
    const { pc, clock } = clockAlone();
    const start = pc.time;
    for (let day = 1; day <= 3 * 365; day++) {
      // It counts almost nine seconds a day too many or too few, and Windows puts only its clock right.
      pc.running = day * DAY * (1 + drift);
      pc.time = start + day * DAY + (day % 7) * DAY * drift;
      assert.ok(clock.read().isSure, `day ${day}`);
    }
    assert.deepEqual(clock.takeJumps(), []);
  }
});

test("time counted during a doubt is kept: after three days and a restart, the right clock is believed", async () => {
  const { pc, runJobs, restart, checkIn, clerk } = await openWithClock();
  pc.set(TWO_YEARS);
  pc.pass(3 * DAY);
  await runJobs();
  pc.set(0);
  const { front } = await restart(MINUTE);
  await front.signIn(clerk.username, clerk.password);
  const { isSure, isDaySure } = await clockOf(front);
  assert.deepEqual([isSure, isDaySure], [true, true]);
  assert.notEqual(await front.refused("frontOffice.checkIn", checkIn), "CLOCK_IN_DOUBT");
});

test("the time zone and summer time of the computer change nothing", () => {
  const zone = process.env.TZ;
  onTestFinished(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  // Half an hour past midnight in Lagos, on the night the clocks change in London.
  const moment = Date.parse("2026-03-28T23:30:00Z");
  const offsets = new Set<number>();
  for (const TZ of ["Africa/Lagos", "Europe/London", "America/Los_Angeles", "Pacific/Auckland"]) {
    process.env.TZ = TZ;
    offsets.add(new Date(moment).getTimezoneOffset());
    assert.deepEqual([calendarDay(moment), hotelDay(moment), timeOn("2026-03-29", "00:30")], ["2026-03-29", "2026-03-28", moment], TZ);
  }
  assert.equal(offsets.size, 4, "the time zone did change");
});

test("after two weeks off, bookings and payments work, what needs the day waits, and the desk says that the time is right", async () => {
  const { restart, clerk, night, checkIn, payment, booking, kept: keptThen } = await openWithClock();
  const before = keptThen();
  const { db, front, desk, runJobs, kept, owner } = await restart(14 * DAY);
  await runJobs();
  const { isSure, isDaySure } = await clockOf(front);
  assert.deepEqual([isSure, isDaySure], [false, false]);
  assert.deepEqual([kept().held, kept().offered, kept().closed], [before.held, before.offered, before.closed]);

  await front.do("finance.takePayment", payment);
  await desk.do("reservations.createBooking", booking);
  const { status, body } = await front.send("frontOffice.checkIn", checkIn);
  assert.deepEqual([status, body.error.code], [409, "CLOCK_IN_DOUBT"]);
  assert.match(body.error.message, /If it is wrong, set the computer's clock first\. If it is right, confirm it/);
  assert.equal(await owner.refused("finance.closeDay", { day: night(0) }), "CLOCK_IN_DOUBT");

  const answer = await confirming(front, clerk.password);
  assert.equal(await front.refused("it.confirmClock", { ...answer, password: "wrong" }), "WRONG_PASSWORD");
  assert.equal(await front.refused("it.confirmClock", { ...answer, pcTime: answer.pcTime - 11 * MINUTE }), "CLOCK_CHANGED");
  const waits = async () => (await owner.read("finance/openDay")).body.day.waitsForManager;
  assert.equal(await waits(), false);
  const far = db.prepare("SELECT count(*) FROM jobs WHERE run_at > ?").pluck();
  db.prepare("UPDATE jobs SET run_at = ? WHERE kind = 'endHolds'").run(answer.pcTime + TWO_YEARS);
  await front.do("it.confirmClock", answer);
  assert.equal(far.get(answer.pcTime + HOUR), 0, "a job that was put off for years is due again");
  await runJobs();
  assert.deepEqual([kept().held, kept().offered], [0, 0], "what ended in those two weeks ends now");
  assert.ok(kept().closed! > before.closed!, "the broken room stays closed");

  await owner.signIn(OWNER.username, OWNER.password);
  assert.equal(await waits(), true);
  assert.equal((await front.signIn(clerk.username, clerk.password)).status, 200);
  assert.deepEqual(await clockOf(front), { isSure: true, isDaySure: true, now: answer.pcTime, pcTime: answer.pcTime });
  assert.notEqual(await front.refused("frontOffice.checkIn", checkIn), "CLOCK_IN_DOUBT");
});

test("a wake-up call from while the server was off is loud at the start, and when nobody knows the time all of them are", async () => {
  const { pc, restart, front, checkIn, clerk } = await openWithClock();
  await front.do("frontOffice.checkIn", checkIn);
  const ask = async (browser: Browser, time: string) => browser.do("guestRequests.addRequest", { bookingId: checkIn.bookingId, kind: "wake-up", time });
  await ask(front, "18:00");
  const { requestId } = await ask(front, "05:30");
  const callsOf = async (browser: Browser) => (await browser.read("guestRequests/wakeUps")).body as { isTimeUnsure: boolean; items: any[] };
  assert.deepEqual(await callsOf(front), { isTimeUnsure: false, items: [] });
  pc.set(TWO_YEARS);
  assert.deepEqual((await callsOf(front)).items, [], "a jump of the clock calls nobody");
  pc.set(0);

  const later = await restart(5 * HOUR);
  const stream = await later.owner.listen();
  await stream.next();
  await later.runJobs();
  const heard = (await stream.next())!.data;
  assert.deepEqual([heard.topic, heard.record], ["guestRequests", "wakeUp"]);
  const { isTimeUnsure, items } = await callsOf(later.front);
  assert.deepEqual([isTimeUnsure, items.map(({ isMissed }) => isMissed)], [false, [true]]);

  const lost = await restart(3 * DAY);
  await lost.front.signIn(clerk.username, clerk.password);
  const unsure = await callsOf(lost.front);
  assert.deepEqual([unsure.isTimeUnsure, unsure.items.length], [true, 2], "also the one that is still to come by what the server knew");
  const { version } = unsure.items.find((each) => each.requestId === requestId);
  assert.equal(await lost.front.refused("guestRequests.addRequest", { bookingId: checkIn.bookingId, kind: "wake-up", time: "06:00" }), "TIME_UNSURE");
  await lost.front.do("guestRequests.addRequest", { bookingId: checkIn.bookingId, kind: "towels" });
  await lost.front.do("guestRequests.finishRequest", { requestId, version });
});

test("the commands that wait for a sure day", () => {
  assert.deepEqual(commands.filter(({ needsToday }) => needsToday).map(({ name }) => name).sort(), [
    "finance.closeDay", "frontOffice.checkIn", "frontOffice.checkOut", "frontOffice.extendStay", "frontOffice.leaveEarly", "frontOffice.moveRoom",
    "frontOffice.setLateCheckout", "frontOffice.walkIn", "housekeeping.requestRush", "property.closeRoom", "property.reopenRoom", "reservations.cancelBooking",
    "reservations.changeDates", "reservations.markNoShow", "reservations.offerRoom", "setup.setBusinessDate", "signature.askToSign",
  ]);
});

test("the desk can't confirm a wrong time: not while the server knows it, nor one that is over, nor one far away", async () => {
  const { pc, restart, front, clerk } = await openWithClock();
  const refused = async (browser: Browser, wrongBy: number) => {
    pc.set(wrongBy);
    return browser.refused("it.confirmClock", await confirming(browser, clerk.password));
  };
  for (const wrongBy of [-30 * DAY, 30 * DAY]) assert.equal(await refused(front, wrongBy), "NOT_YOURS");
  const { front: after } = await restart(2 * DAY);
  for (const wrongBy of [-30 * DAY, 32 * DAY]) assert.equal(await refused(after, wrongBy), "NOT_YOURS");
});

test("a flat battery: the clock is years back at the start, and putting it right is enough", async () => {
  const { pc, restart, checkIn } = await openWithClock();
  pc.set(-10 * 365 * DAY);
  const { front, runJobs } = await restart(HOUR);
  await runJobs();
  assert.equal(await front.refused("frontOffice.checkIn", checkIn), "CLOCK_IN_DOUBT");
  pc.set(0);
  await front.do("frontOffice.checkIn", checkIn);
});

test("while the server knows the time only a manager can confirm another, and a wrong answer can be put right", async () => {
  const { db, pc, runJobs, front, owner, clerk } = await openWithClock();
  pc.set(32 * DAY);
  assert.equal(await front.refused("it.confirmClock", await confirming(front, clerk.password)), "NOT_YOURS");
  await owner.do("it.confirmClock", await confirming(owner, OWNER.password));
  // Everyone signs in again, now with a time that is a month too late.
  assert.equal((await owner.signIn(OWNER.username, OWNER.password)).status, 200);
  assert.equal((await clockOf(owner)).isSure, true);
  await runJobs();

  pc.set(0);
  assert.equal((await clockOf(owner)).isSure, false);
  db.prepare("UPDATE jobs SET failures = 3").run();
  await owner.do("it.confirmClock", await confirming(owner, OWNER.password));
  const { isSure, now } = await clockOf(owner);
  assert.equal(isSure, true);
  assert.equal(db.prepare("SELECT max(expires_at) FROM sessions").pluck().get(), now + 16 * HOUR, "no sign-in lasts a month");
  await runJobs();
  assert.equal(db.prepare("SELECT max(run_at) <= ? FROM jobs").pluck().get(now + HOUR), 1, "the jobs run at their times again");
});
