import assert from "node:assert/strict";
import { guest as guestRead, guests as guestsRead } from "@hms/contract/guests/guests";
import { test } from "vitest";
import { GUEST, openForGuests } from "./propertyHotel.ts";
import { countRows } from "./testServer.ts";

const profile = async (desk: any, guestId: string) => guestRead.result.parse((await desk.read(`guests/guest?guestId=${guestId}`)).body).guest;

test("a returning guest is found by name and phone, and what they give now replaces older details", async () => {
  const { server, desk, night, reserve } = await openForGuests();
  const first = await reserve({ guest: { ...GUEST, email: "old@mail.com", address: "Enugu" }, isVip: true });
  const again = await reserve({ arrival: night(5), guest: { name: "ngozi  eze", phone: "+234 803 123 4567", email: "new@mail.com" } });
  assert.equal(again.guestId, first.guestId);
  const guest = (await profile(desk, first.guestId))!;
  assert.deepEqual([guest.number, guest.name, guest.email, guest.address, guest.isVip], ["G-001", GUEST.name, "new@mail.com", "Enugu", true]);
  assert.deepEqual(guest.bookings.map(({ number }) => number), ["BK-2802", "BK-2801"]);

  const namesake = await reserve({ arrival: night(9), guest: { name: GUEST.name, phone: "0805 555 5555" } });
  const relative = await reserve({ arrival: night(9), guest: { name: "Obi Eze", phone: GUEST.phone } });
  assert.equal(new Set([first, namesake, relative].map(({ guestId }) => guestId)).size, 3, "a name alone, or a phone alone, is someone else");
  assert.equal((await reserve({ arrival: night(12), guest: { name: "ngozi eze", phone: "0806 666 6666" }, guestId: namesake.guestId })).guestId, namesake.guestId,
    "unless the desk picked the profile");
  assert.equal(countRows(server.db, "guests"), 3);
});

test("a booking never turns one guest into another", async () => {
  const { server, desk, night, reserve, whyNot } = await openForGuests();
  const ada = await reserve({ guest: { name: "Ada Obi", phone: "0803 111 1111", email: "bookings@agency.com" } });
  const error = await whyNot({ arrival: night(2), guestId: ada.guestId, guest: { name: "Bola Ade", phone: "0803 222 2222" } });
  assert.deepEqual([error.code, error.message], ["OTHER_NAME", "This is Ada Obi's profile. Change the name there, or book a new guest."]);

  const namesake = await reserve({ arrival: night(2), guest: { name: "Ada Obi", phone: "0805 333 3333", email: "bookings@agency.com" } });
  assert.notEqual(namesake.guestId, ada.guestId, "one agency email, two phones");
  assert.equal((await profile(desk, ada.guestId))!.phone, "0803 111 1111");
  assert.equal(countRows(server.db, "guests"), 2);
  const later = await reserve({ arrival: night(4), guest: { name: "Ada Obi", phone: "0805 333 3333", email: "own@mail.com" } });
  assert.equal(later.guestId, namesake.guestId);
  const noPhone = await reserve({ arrival: night(5), guest: { name: "Ada Obi", email: "own@mail.com" } });
  assert.equal(noPhone.guestId, namesake.guestId, "an email is enough when no phone speaks against it");
});

test("joining keeps both allergies, and writes the other profile's details in the note", async () => {
  const { desk } = await openForGuests();
  const add = async (contact: object, care: object) => (await desk.do("guests.addGuest", { contact, care })).guestId as string;
  const keepId = await add({ ...GUEST, address: "Enugu", company: "Zuma Ltd" }, { allergy: "Peanuts", tier: "Gold" });
  const dropId = await add({ name: "N. Eze", phone: "0809 999 9999", email: "n@mail.com", address: "enugu", company: "Aso Ltd" }, { allergy: "Penicillin", tier: "Platinum" });
  await desk.do("guests.mergeGuests", { keepId, dropId, reason: "Same person" });
  const guest = (await profile(desk, keepId))!;
  assert.deepEqual([guest.allergy, guest.phone, guest.email], ["Peanuts; Penicillin", GUEST.phone, "n@mail.com"]);
  assert.equal(guest.notes[0]!.text, "Joined with N. Eze, G-002. Same person. Also had: phone 0809 999 9999, company Aso Ltd, tier Platinum.");
  const same = await add({ name: "Ngozi E", phone: "0801 000 0000" }, { allergy: "peanuts; penicillin" });
  await desk.do("guests.mergeGuests", { keepId, dropId: same, reason: "Same person" });
  assert.equal((await profile(desk, keepId))!.allergy, "Peanuts; Penicillin");
});

test("profiles: add once, change with the version seen, note, search and page", async () => {
  const { server, desk } = await openForGuests();
  const contact = { ...GUEST, company: "Zuma Ltd" };
  const { guestId, number } = await desk.do("guests.addGuest", { contact, care: { tier: "Gold", allergy: "Peanuts" } });
  const twin = (await desk.send("guests.addGuest", { contact, care: {} })).body.error;
  assert.deepEqual([twin.code, twin.message, twin.details.guestId], ["ALREADY_THERE", "Ngozi Eze already has a profile, G-001.", guestId]);
  assert.equal(number, "G-001");
  const change = { guestId, version: 1, contact: { ...contact, company: "" }, care: { tier: "Platinum" } };
  assert.equal((await desk.do("guests.updateGuest", change)).version, 2);
  assert.equal(await desk.refused("guests.updateGuest", change), "CHANGED");
  await desk.do("guests.addGuestNote", { guestId, text: "Likes room 101" });
  const guest = (await profile(desk, guestId))!;
  assert.deepEqual([guest.company, guest.tier, guest.allergy, guest.notes.map(({ text, by }) => [text, by])], ["", "Platinum", "", [["Likes room 101", "Person rsv"]]]);

  const log = JSON.stringify(server.db.prepare("SELECT before, after FROM audit_log WHERE record LIKE 'guest%'").raw().all());
  assert.ok(log.includes("company"), "it says what changed");
  for (const detail of [GUEST.name, GUEST.phone, "Zuma Ltd", "Peanuts", "room 101"]) assert.ok(!log.includes(detail), detail);

  await desk.do("guests.addGuest", { contact: { name: "Ada Obi", email: "ada@mail.com" }, care: {} });
  const list = async (query: string) => guestsRead.result.parse((await desk.read(`guests/guests?${query}`)).body);
  const page = await list("limit=1");
  assert.deepEqual([page.items[0]!.name, (await list(`limit=1&after=${encodeURIComponent(page.next!)}`)).items[0]!.name], ["Ada Obi", "Ngozi Eze"]);
  for (const text of ["ADA", "ada@", "G-002"]) assert.deepEqual((await list(`text=${text}`)).items.map(({ name }) => name), ["Ada Obi"], text);
  assert.deepEqual((await list("text=nobody")).items, []);
});

test("two profiles of one person become one, with every booking and note, and the kept details win", async () => {
  const { server, desk, night, reserve, show } = await openForGuests();
  const keep = await reserve();
  const drop = await reserve({ arrival: night(3), guest: { name: "Ngozi Eze-Obi", phone: "0809 999 9999", email: "ngozi@mail.com" }, isVip: true });
  await desk.do("guests.addGuestNote", { guestId: drop.guestId, text: "Vegetarian" });
  const merge = { keepId: keep.guestId, dropId: drop.guestId, reason: "Same passport" };
  assert.equal(await desk.refused("guests.mergeGuests", { ...merge, dropId: keep.guestId }), "INVALID_INPUT");
  await desk.do("guests.mergeGuests", merge);
  const guest = (await profile(desk, keep.guestId))!;
  assert.deepEqual([guest.name, guest.phone, guest.email, guest.isVip, guest.bookings.length], [GUEST.name, GUEST.phone, "ngozi@mail.com", true, 2]);
  assert.deepEqual(guest.notes.map(({ text }) => text), ["Joined with Ngozi Eze-Obi, G-002. Same passport. Also had: phone 0809 999 9999.", "Vegetarian"]);
  assert.equal(await profile(desk, drop.guestId), null);
  const moved = await show(drop.bookingId);
  assert.deepEqual([moved.guestId, moved.guestName, moved.version], [keep.guestId, GUEST.name, 2]);
  assert.equal(await desk.refused("guests.mergeGuests", merge), "NO_SUCH_GUEST");
  assert.deepEqual(server.db.pragma("foreign_key_check"), []);
});
