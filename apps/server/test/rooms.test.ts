import assert from "node:assert/strict";
import { test } from "vitest";
import { openWithRooms } from "./propertyHotel.ts";

test("room types and rooms: added, changed, listed in order, removed", async () => {
  const { owner, standard } = await openWithRooms();
  const { roomTypeId } = await owner.do("property.addRoomType", { name: "Studio", priceKobo: 9_000_000, amenities: ["Kitchenette"] });
  await owner.do("property.addRooms", { roomTypeId, numbers: ["1001", " g1 ", "9"] });
  const rooms = (await owner.read("property/rooms")).body.items;
  assert.deepEqual(rooms.map(({ number, floor }: any) => [number, floor]), [["9", 0], ["G1", 0], ["101", 1], ["102", 1], ["201", 2], ["1001", 10]]);

  const types = async () => (await owner.read("property/roomTypes")).body.items;
  const [first, , studio] = await types();
  assert.deepEqual([first.code, first.maxGuests, first.priceKobo, first.rooms], ["STA", 2, 3_500_000, 2]);
  assert.deepEqual([studio.code, studio.position, studio.amenities], ["STU", 3, ["Kitchenette"]]);

  const change = { roomTypeId: standard, version: first.version, name: "Classic", position: 9, maxGuests: 3 };
  await owner.do("property.changeRoomType", change);
  assert.equal((await types()).at(-1).name, "Classic");
  const stale = await owner.send("property.changeRoomType", { ...change, name: "Other" });
  assert.deepEqual([stale.status, stale.body.error.code, stale.body.error.details.current.name], [409, "CHANGED", "Classic"]);

  assert.equal(await owner.refused("property.removeRoomType", { roomTypeId }), "IN_USE", "it has rooms");
  for (const { id, roomTypeId: type } of rooms) if (type === roomTypeId) await owner.do("property.removeRoom", { roomId: id });
  await owner.do("property.removeRoomType", { roomTypeId });
  assert.equal((await types()).length, 2);
  await owner.do("property.addRoomType", { name: "Studio", priceKobo: 100 });
});

test("a room or a type is on the list once, and a refused list adds nothing", async () => {
  const { owner, standard } = await openWithRooms();
  const add = (numbers: string[]) => owner.send("property.addRooms", { roomTypeId: standard, numbers });
  const twice = await add(["103", "201"]);
  assert.deepEqual([twice.body.error.code, twice.body.error.message], ["ROOM_LISTED", "Room 201 is already on the list."]);
  assert.equal((await add(["103", "103"])).body.error.code, "ROOM_LISTED");
  assert.equal((await add(["1234567"])).body.error.message, "Enter a room number: up to 6 letters or digits.");
  assert.equal((await owner.read("property/rooms")).body.items.length, 3);
  assert.equal(await owner.refused("property.addRoomType", { name: "deluxe", priceKobo: 100 }), "NAME_TAKEN");
  assert.equal(await owner.refused("property.addRooms", { roomTypeId: "nothing", numbers: ["1"] }), "NO_SUCH_ROOM_TYPE");
});

test("a room stays while it is booked, closed, or needed by a booking with no room", async () => {
  const { owner, standard, roomIds, book, night, server } = await openWithRooms();
  const why = async (number: string) => (await owner.send("property.removeRoom", { roomId: roomIds[number] })).body.error.message as string;
  book("A", standard, 300, 1, roomIds["101"]);
  assert.match(await why("101"), /^Room 101 is booked on .+ Move that guest to another room first\.$/);
  book("B", standard, 300, 1);
  assert.match(await why("102"), /^Room 102 is needed on .+ for a group, or a booking that has no room yet\.$/);
  await owner.do("property.closeRoom", { roomId: roomIds["201"], from: night(3), until: night(3), reason: "Painting" });
  assert.match(await why("201"), /is closed/);

  server.db.exec("DELETE FROM room_nights");
  await owner.do("property.removeRoom", { roomId: roomIds["102"] });
  assert.equal(await owner.refused("property.removeRoom", { roomId: roomIds["102"] }), "NO_SUCH_ROOM");
  await owner.do("property.addRooms", { roomTypeId: standard, numbers: ["102"] });
});

test("the desk reads rooms, rates and tax, and only hotel managers change them", async () => {
  const { hire, owner, standard, plan, night } = await openWithRooms();
  const { desk, personId } = await hire("FD");
  await owner.do("people.setLevel", { personId, level: "Manager" });
  const cleaner = await hire("HK");
  const change = { roomTypeId: standard, priceKobo: 100, from: night(0) };
  const tries = {
    "property.addRoomType": { name: "X", priceKobo: 100 },
    "property.setRoomTypePrice": change,
    "property.addRooms": { roomTypeId: standard, numbers: ["1"] },
    "property.setRatePlanPrice": { ratePlanId: plan, price: null, from: night(0) },
    "property.setNightPrices": { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(0) }], priceKobo: 100 },
    "property.setNightRules": { squares: [{ roomTypeId: standard, night: night(0) }], isClosed: true, minNights: 1 },
    "settings.setBookingPolicy": { version: 1, policy: {} },
    "settings.setExtras": { version: 1, extras: [] },
  };
  for (const [name, input] of Object.entries(tries)) {
    assert.equal(await desk.refused(name, input), "NOT_YOURS", name);
    assert.equal(await cleaner.desk.refused(name, input), "NOT_ALLOWED", name);
  }
  assert.equal(await desk.refused("property.closeRoom", { roomId: "x", from: night(0), until: null, reason: "None" }), "NOT_ALLOWED");
  assert.equal(await desk.refused("property.setTax", { kind: "vat", rateBp: 0, from: night(0) }), "NOT_ALLOWED");
  for (const path of ["roomTypes", "rooms", "ratePlans", "taxes", "closures", `availability?from=${night(0)}`]) {
    assert.equal((await desk.read(`property/${path}`)).status, 200, path);
  }
  assert.equal((await cleaner.desk.read("property/ratePlans")).status, 403);
  await owner.do("property.setRoomTypePrice", change);
});

test("a cleaner's screen hears of a new room, and not of a price", async () => {
  const { hire, owner, standard, plan } = await openWithRooms();
  const cleaner = await hire("HK");
  const stream = await cleaner.desk.listen();
  await owner.do("property.setRatePlanPrice", { ratePlanId: plan, price: null, from: "2099-01-01" });
  await owner.do("property.addRooms", { roomTypeId: standard, numbers: ["103"] });
  assert.equal((await stream.next())!.event, "reload");
  assert.equal((await stream.next())!.data.topic, "rooms");
});
