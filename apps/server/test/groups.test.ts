import assert from "node:assert/strict";
import { group as groupRead, groups as groupsRead, holds as holdsRead } from "@hms/contract/reservations/groups";
import { test } from "vitest";
import type { Browser } from "./hotel.ts";
import { openForGuests } from "./propertyHotel.ts";
import { countRows } from "./testServer.ts";

const VAT = (kobo: number) => Math.round(kobo * 1.075);
const PRIVATE = { name: "Adeyemi Wedding", organizer: "Bolu Adeyemi", phone: "0803 555 2233", email: "bolu@adeyemi.ng", notes: "Bridal suite by 14:00" };

/** The hotel of the bookings tests, with ten more Standard rooms: twelve in all. */
async function openForGroups() {
  const hotel = await openForGuests();
  const { owner, desk, standard, plan, night, form } = hotel;
  await owner.do("property.addRooms", { roomTypeId: standard, numbers: Array.from({ length: 10 }, (_, i) => String(110 + i)) });
  const quoteOf = async (path: string) => (await desk.read(path)).body;

  /** What the Group Bookings screen sends: five Standard rooms for two nights from night 5, unless told otherwise. */
  async function block({ rooms = [{ roomTypeId: standard, rooms: 5 }], ...rest }: Record<string, any> = {}) {
    const input = { arrival: night(5), nights: 2, ratePlanId: plan, cutoff: night(3), rooms, ...rest };
    let totalKobo = 0;
    for (const each of rooms) {
      const quote = await quoteOf(`property/quote?ratePlanId=${plan}&roomTypeId=${each.roomTypeId}&from=${input.arrival}&nights=${input.nights}`);
      totalKobo += quote.totalKobo * each.rooms;
    }
    return { totalKobo, ...input };
  }
  const holdGroup = async (choices: Record<string, unknown> = {}, who: Browser = desk) =>
    (await who.do("reservations.holdGroup", { ...PRIVATE, kind: "Wedding", ...await block(choices) })) as { groupId: string; number: string };
  const guestForm = async (groupId: string, n: number, choices: Record<string, unknown> = {}) => {
    const { ratePlanId: _, totalKobo: __, ...input } = await form({ arrival: night(5), nights: 2, guest: { name: `Guest ${n}`, phone: PRIVATE.phone }, ...choices });
    const { quote } = await quoteOf(`reservations/groupQuote?groupId=${groupId}&roomTypeId=${input.roomTypeId}&arrival=${input.arrival}&nights=${input.nights}`);
    return { totalKobo: quote.totalKobo, ...input, ...choices, groupId };
  };
  const pickUp = async (groupId: string, n: number, choices?: Record<string, unknown>) =>
    (await desk.do("reservations.pickUpGroupRoom", await guestForm(groupId, n, choices))) as { bookingId: string; guestId: string };
  const showGroup = async (groupId: string) => groupRead.result.parse((await desk.read(`reservations/group?groupId=${groupId}`)).body).group!;
  const countOn = async (n: number, roomTypeId = standard) => {
    const { items } = (await desk.read(`property/availability?from=${night(n)}&nights=1`)).body;
    const { booked, held, free } = items.find((item: any) => item.roomTypeId === roomTypeId);
    return [booked, held, free];
  };
  return { ...hotel, block, holdGroup, guestForm, pickUp, showGroup, countOn };
}

test("a group from the first call to the last guest: hold, deposit, guests, release and a cancellation", async () => {
  const { desk, night, standard, holdGroup, pickUp, showGroup, countOn } = await openForGroups();
  const { groupId, number } = await holdGroup();
  assert.equal(number, "GRP-001");
  assert.deepEqual(await countOn(5), [0, 5, 7]);
  const totalKobo = VAT(3_500_000) * 10;
  const { status, folioNumber, depositDueKobo, rooms, nights } = await showGroup(groupId);
  assert.deepEqual([status, folioNumber, nights, rooms], ["tentative", "FO-GRP-001", 2, [{ roomTypeId: standard, rooms: 5 }]]);
  assert.equal(depositDueKobo, totalKobo * 0.3);

  assert.deepEqual(await desk.do("reservations.takeGroupPayment", { groupId, payment: { amountKobo: 5_000_000, method: "transfer", reference: "TRF 9" } }), { paidKobo: 5_000_000 });
  const first = await pickUp(groupId, 1);
  await pickUp(groupId, 2);
  assert.deepEqual(await countOn(5), [2, 3, 7]);

  const held = holdsRead.result.parse((await desk.read(`reservations/holds?from=${night(5)}&nights=3`)).body).items;
  assert.deepEqual(held, [5, 6].map((n) => ({ night: night(n), roomTypeId: standard, rooms: 3, group: { id: groupId, name: PRIVATE.name } })));

  const { version } = await desk.do("reservations.releaseGroup", { groupId, version: 1 });
  assert.deepEqual(await countOn(5), [2, 0, 10]);
  assert.equal(await desk.refused("reservations.releaseGroup", { groupId, version }), "NOTHING_HELD");
  await desk.do("reservations.cancelBooking", { bookingId: first.bookingId, reason: "Not coming", keptKobo: 0 });
  assert.deepEqual(await countOn(5), [1, 0, 11]);

  const after = await showGroup(groupId);
  assert.deepEqual([after.totalKobo, after.paidKobo, after.depositDueKobo], [totalKobo, 5_000_000, totalKobo * 0.3 - 5_000_000]);
  assert.deepEqual(after.bookings.map(({ guestName, status }) => [guestName, status]), [["Guest 1", "cancelled"], ["Guest 2", "confirmed"]]);
  assert.deepEqual(after.nightList.map(({ held, taken, stillHeld }) => [held, taken, stillHeld]), [[5, 1, 0], [5, 1, 0]]);
  assert.ok(after.releasedAt);
  assert.equal(after.payments[0]!.reference, "TRF 9");
});

test("no group before setup is finished, for nights that have passed, or with a cut-off that makes no sense", async () => {
  const { desk, night, standard, deluxe, block, holdGroup } = await openForGroups();
  const why = async (choices: Record<string, unknown>) => (await desk.send("reservations.holdGroup", { name: "G", ...await block(choices) })).body.error;
  assert.equal((await why({ arrival: night(-1), cutoff: night(-1) })).code, "IN_THE_PAST");
  assert.equal((await why({ arrival: night(364) })).code, "TOO_FAR_AHEAD");
  assert.equal((await why({ cutoff: night(6) })).code, "WRONG_CUTOFF");
  assert.equal((await why({ cutoff: night(-1) })).code, "WRONG_CUTOFF");
  assert.equal((await why({ totalKobo: 1 })).code, "PRICE_CHANGED");
  assert.equal((await why({ rooms: [{ roomTypeId: standard, rooms: 2 }, { roomTypeId: standard, rooms: 1 }] })).code, "INVALID_INPUT");
  await holdGroup();
  const tooMany = await why({ rooms: [{ roomTypeId: standard, rooms: 8 }, { roomTypeId: deluxe, rooms: 1 }] });
  assert.match(tooMany.message, /^Only 7 Standard rooms are free on /);
});

test("group bookings follow the rules of every other booking", async () => {
  const { owner, server, desk, night, deluxe, standard, plan, holdGroup, guestForm, pickUp } = await openForGroups();
  const { groupId } = await holdGroup({ nights: 3, rooms: [{ roomTypeId: standard, rooms: 5 }] });
  const why = async (choices: Record<string, unknown>) =>
    (await desk.send("reservations.pickUpGroupRoom", await guestForm(groupId, 1, { nights: 3, ...choices }))).body.error?.code;
  assert.equal(await why({ totalKobo: 1 }), "PRICE_CHANGED");
  assert.equal(await why({ adults: 9 }), "TOO_MANY_GUESTS");
  assert.equal(await why({ extras: ["Boat"] }), "NO_SUCH_EXTRA");
  assert.equal(await why({ deposit: { amountKobo: 999_999_999, method: "cash" } }), "DEPOSIT_TOO_HIGH");
  assert.equal(await why({ guest: { name: "Nobody" } }), "INVALID_INPUT");

  // The shortest stay counts for a guest who stays less long than the group was promised.
  await owner.do("property.setNightRules", { squares: [5, 6, 7].map((n) => ({ roomTypeId: standard, night: night(n) })), isClosed: false, minNights: 3 });
  assert.equal(await why({ nights: 1 }), "NOT_FOR_SALE");
  // And so does a closed night the group never held.
  await owner.do("property.setNightRules", { squares: [{ roomTypeId: deluxe, night: night(5) }], isClosed: true, minNights: 1 });
  assert.equal(await why({ roomTypeId: deluxe }), "NOT_FOR_SALE");
  assert.equal(countRows(server.db, "bookings"), 0);

  // The same phone, so only the name tells them apart: nobody overwrites anybody.
  const [one, two] = [await pickUp(groupId, 1, { nights: 3 }), await pickUp(groupId, 2, { nights: 3 })];
  assert.notEqual(one.guestId, two.guestId);
  assert.equal(await why({ guestId: one.guestId, guest: { name: "Guest 2", phone: PRIVATE.phone } }), "OTHER_NAME");

  // Cancelling late costs the same as for anyone, and moving first does not avoid it.
  const early = await pickUp(groupId, 3, { arrival: night(0), nights: 3, deposit: { amountKobo: 5_000_000, method: "cash" } });
  const { quote } = (await desk.read(`reservations/endQuote?bookingId=${early.bookingId}&kind=cancelled`)).body;
  assert.equal(quote.keptKobo, 1_750_000);
  await desk.do("reservations.changeDates", { bookingId: early.bookingId, version: 1, arrival: night(20), nights: 3, ratePlanId: plan, totalKobo: VAT(3_500_000) * 3 });
  assert.equal((await desk.read(`reservations/endQuote?bookingId=${early.bookingId}&kind=cancelled`)).body.quote.keptKobo, 1_750_000);
});

test("a promised room keeps its price and stays for sale to the group, whatever changes for others", async () => {
  const { owner, desk, night, standard, plan, holdGroup, pickUp, guestForm, showGroup, countOn } = await openForGroups();
  const { groupId } = await holdGroup();
  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 9_000_000, from: night(0) });
  await owner.do("property.setNightRules", { squares: [5, 6].map((n) => ({ roomTypeId: standard, night: night(n) })), isClosed: true, minNights: 5 });
  const { bookingId } = await pickUp(groupId, 1, { totalKobo: VAT(3_500_000) * 2 });

  // One more night is sold like any other, and the total is told. Going back does not lose the group's price.
  const longer = { bookingId, version: 1, arrival: night(4), nights: 3, ratePlanId: plan };
  assert.equal(await desk.refused("reservations.changeDates", { ...longer, totalKobo: VAT(3_500_000) * 3 }), "PRICE_CHANGED");
  await desk.do("reservations.changeDates", { ...longer, totalKobo: VAT(3_500_000) * 2 + VAT(9_000_000) });
  await desk.do("reservations.changeDates", { bookingId, version: 2, arrival: night(20), nights: 2, ratePlanId: plan, totalKobo: VAT(9_000_000) * 2 });
  assert.deepEqual(await countOn(5), [0, 5, 7], "the room is the group's again");
  await desk.do("reservations.changeDates", { bookingId, version: 3, arrival: night(5), nights: 2, ratePlanId: plan, totalKobo: VAT(3_500_000) * 2 });
  assert.deepEqual(await countOn(5), [1, 4, 7]);

  // The night after is open, so a guest may stay on from the closed nights they were promised.
  const { bookingId: longest } = await pickUp(groupId, 3, { nights: 5, totalKobo: VAT(3_500_000) * 2 + VAT(9_000_000) * 3 });
  await desk.do("reservations.cancelBooking", { bookingId: longest, reason: "Changed plans", keptKobo: 0 });

  // The plan is off for others now.
  async function setPlan(isOn: boolean) {
    const { items: [{ version, roomTypeIds }] } = (await owner.read("property/ratePlans")).body;
    await owner.do("property.changeRatePlan", { ratePlanId: plan, version, name: "Standard Rate", roomTypeIds, isOn });
  }
  await setPlan(false);
  await pickUp(groupId, 2, { totalKobo: VAT(3_500_000) * 2 });

  // After the release a guest pays what everybody pays.
  await desk.do("reservations.releaseGroup", { groupId, version: 1 });
  await setPlan(true);
  await owner.do("property.setNightRules", { squares: [5, 6].map((n) => ({ roomTypeId: standard, night: night(n) })), isClosed: false, minNights: 1 });
  assert.equal((await guestForm(groupId, 3)).totalKobo, VAT(9_000_000) * 2);
  assert.equal((await showGroup(groupId)).totalKobo, VAT(3_500_000) * 10, "what was agreed stays on record");
});

test("with the rate plan off, a guest who has one of the group's nights can take the other, and no night beyond", async () => {
  const { owner, desk, night, plan, holdGroup, pickUp } = await openForGroups();
  const { groupId } = await holdGroup({ rooms: undefined });
  // The group holds no room for a second guest on the first night, so that night is only this guest's own.
  const { bookingId } = await pickUp(groupId, 1, { nights: 1 });
  for (const n of [2, 3, 4, 5]) await pickUp(groupId, n, { nights: 1 });
  const { items: [{ version, roomTypeIds }] } = (await owner.read("property/ratePlans")).body;
  await owner.do("property.changeRatePlan", { ratePlanId: plan, version, name: "Standard Rate", roomTypeIds, isOn: false });
  const stay = (nights: number, seen: number) =>
    ({ bookingId, version: seen, arrival: night(5), nights, ratePlanId: plan, totalKobo: VAT(3_500_000) * nights });
  await desk.do("reservations.changeDates", stay(2, 1));
  assert.equal(await desk.refused("reservations.changeDates", stay(3, 2)), "NOT_FOR_SALE");
});

test("changing the rooms: a kept night keeps its price, a new one has today's, and the total must be told", async () => {
  const { owner, desk, night, standard, plan, holdGroup, showGroup, countOn, block, pickUp } = await openForGroups();
  const { groupId } = await holdGroup({ nights: 3 });
  await pickUp(groupId, 1, { nights: 3 });
  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 9_000_000, from: night(0) });
  const change = async (choices: Record<string, unknown>) => ({ groupId, version: 1, ...await block({ nights: 3, ...choices }) });

  const later = await change({ arrival: night(7), cutoff: night(7) });
  assert.equal(await desk.refused("reservations.changeGroupRooms", later), "PRICE_CHANGED");
  const told = (await desk.send("reservations.changeGroupRooms", later)).body.error.details.totalKobo;
  assert.equal(told, (VAT(3_500_000) + VAT(9_000_000) * 2) * 5);
  await desk.do("reservations.changeGroupRooms", { ...later, totalKobo: told });
  assert.deepEqual([await countOn(5), await countOn(7), await countOn(9)], [[1, 0, 11], [1, 4, 7], [0, 5, 7]], "the guest keeps their own days");
  assert.equal(await desk.refused("reservations.changeGroupRooms", { ...later, totalKobo: told }), "CHANGED");

  // Three nights were held. One of them can't be kept alone if it asks for a longer stay.
  await owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: night(7) }], isClosed: false, minNights: 3 });
  const short = { ...later, version: 2, nights: 1, totalKobo: VAT(3_500_000) * 5 };
  assert.equal(await desk.refused("reservations.changeGroupRooms", short), "NOT_FOR_SALE");
  const details = { ...PRIVATE, groupId, version: 2, stage: "confirmed", contract: "signed", depositPct: 50 };
  await desk.do("reservations.changeGroup", details);
  const { status, contract, cutoff, depositDueKobo, totalKobo } = await showGroup(groupId);
  assert.deepEqual([status, contract, cutoff, depositDueKobo], ["confirmed", "signed", night(7), Math.round(totalKobo / 2)]);
  assert.equal(await desk.refused("reservations.changeGroup", details), "CHANGED");
  assert.equal(plan, (await showGroup(groupId)).ratePlanId);
});

test("once the group's day of arrival has gone, its rooms are not held again", async () => {
  const { server, desk, night, holdGroup, block } = await openForGroups();
  const { groupId } = await holdGroup();
  server.db.prepare("UPDATE groups SET arrival = ?, cutoff = ?").run(night(-1), night(-1));
  assert.equal(await desk.refused("reservations.changeGroupRooms", { groupId, version: 1, ...await block() }), "HAS_ARRIVED");
  assert.equal(await desk.refused("reservations.releaseGroup", { groupId: "nobody", version: 1 }), "NO_SUCH_GROUP");
});

test("released rooms are held again only when someone asks for them, if they are still free, at today's price", async () => {
  const { owner, desk, night, standard, holdGroup, showGroup, countOn, block, reserve } = await openForGroups();
  const { groupId } = await holdGroup();
  await desk.do("reservations.releaseGroup", { groupId, version: 1 });
  await desk.do("reservations.changeGroup", { ...PRIVATE, groupId, version: 2, notes: "Called twice" });
  assert.deepEqual(await countOn(5), [0, 0, 12], "a new note holds nothing");

  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 9_000_000, from: night(0) });
  for (let i = 0; i < 8; i++) await reserve({ arrival: night(5) });
  const { body } = await desk.send("reservations.changeGroupRooms", { groupId, version: 3, ...await block() });
  assert.match(body.error.message, /^Only 4 Standard rooms are free/);
  await desk.do("reservations.changeGroupRooms", { groupId, version: 3, ...await block({ rooms: [{ roomTypeId: standard, rooms: 4 }] }) });
  assert.deepEqual(await countOn(5), [8, 4, 0]);
  const { releasedAt, totalKobo } = await showGroup(groupId);
  assert.deepEqual([releasedAt, totalKobo], [null, VAT(9_000_000) * 8]);
});

test("a group is cancelled after its guests, gives its rooms back, and its deposit stays on record", async () => {
  const { desk, holdGroup, pickUp, showGroup, countOn, guestForm } = await openForGroups();
  const { groupId } = await holdGroup();
  await desk.do("reservations.takeGroupPayment", { groupId, payment: { amountKobo: 700_000, method: "cash" } });
  const { bookingId } = await pickUp(groupId, 1);
  const cancel = { groupId, version: 1, reason: "Venue changed" };
  assert.equal(await desk.refused("reservations.cancelGroup", cancel), "HAS_BOOKINGS");
  await desk.do("reservations.cancelBooking", { bookingId, reason: "Venue changed", keptKobo: 0 });
  assert.deepEqual(await desk.do("reservations.cancelGroup", cancel), { version: 2, owedBackKobo: 700_000 });
  assert.deepEqual(await countOn(5), [0, 0, 12]);
  const { status, cancelReason, depositDueKobo } = await showGroup(groupId);
  assert.deepEqual([status, cancelReason, depositDueKobo], ["cancelled", "Venue changed", 0]);
  assert.equal(await desk.refused("reservations.pickUpGroupRoom", await guestForm(groupId, 2)), "NOT_OPEN");
  assert.equal(await desk.refused("reservations.takeGroupPayment", { groupId, payment: { amountKobo: 1, method: "cash" } }), "NOT_OPEN");
});

test("a guest whose room the group pays for owes no deposit; the others do", async () => {
  const { desk, show, holdGroup, pickUp } = await openForGroups();
  const { groupId } = await holdGroup();
  const { bookingId } = await pickUp(groupId, 1);
  assert.deepEqual([(await show(bookingId)).depositDueKobo, (await show(bookingId)).groupId], [0, groupId]);
  await desk.do("reservations.changeGroup", { ...PRIVATE, groupId, version: 1, roomsPaidBy: "guests" });
  assert.equal((await show(bookingId)).depositDueKobo, VAT(3_500_000));
});

test("lists come in pages, and nothing about the organizer reaches the audit log, central or the live events", async () => {
  const { server, desk, night, holdGroup, pickUp } = await openForGroups();
  const ids = [];
  for (const n of [9, 5, 7]) ids.push((await holdGroup({ arrival: night(n), rooms: undefined })).groupId);
  await desk.do("reservations.changeGroup", { ...PRIVATE, groupId: ids[0], version: 1, notes: "Call Bolu first" });
  await pickUp(ids[1]!, 1);
  const pageOf = async (after: string) => groupsRead.result.parse((await desk.read(`reservations/groups?limit=2&after=${encodeURIComponent(after)}`)).body);
  const first = await pageOf("");
  const second = await pageOf(first.next!);
  assert.deepEqual([...first.items, ...second.items].map(({ arrival }) => arrival), [night(5), night(7), night(9)]);
  assert.equal(second.next, null);

  const { db } = server;
  const kept = ["audit_log", "events", "outbox"].map((table) => JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all())).join();
  for (const secret of ["Adeyemi", "Bolu", "5552233", "555 2233", "Bridal"]) assert.ok(!kept.includes(secret), secret);
  assert.match(kept, /changed.{1,10}notes/, "it says that the notes changed");
});
