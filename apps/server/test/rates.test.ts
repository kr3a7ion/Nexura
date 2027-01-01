import assert from "node:assert/strict";
import { test } from "vitest";
import { taxRateOn, vatOn } from "../src/kernel/tax.ts";
import { inRatio } from "../src/modules/property/prices.ts";
import { openWithRooms } from "./propertyHotel.ts";
import { newDatabase } from "./newDatabase.ts";
import { tempDir } from "./tempDir.ts";

const NAIRA = 100;
const only = (items: { roomTypeId: string; priceKobo: number }[], type: string) =>
  items.filter(({ roomTypeId }) => roomTypeId === type).map(({ priceKobo }) => priceKobo / NAIRA);

test("a plan's price is for one type, and the others keep their ratio to it, to the naira", () => {
  // The front end's planRate: Math.round(plan × type ÷ first type), in naira.
  for (const [plan, type, first] of [[28_000, 55_000, 35_000], [45_294, 85_000, 35_000], [42_000, 70_000, 35_001], [1, 3, 2]] as const) {
    assert.equal(inRatio(plan * NAIRA, type * NAIRA, first * NAIRA), Math.round((plan * type) / first) * NAIRA);
  }
  assert.equal(inRatio(1 * NAIRA, 500 * NAIRA, 35_000 * NAIRA), 1 * NAIRA, "a room is never free by rounding");
  assert.equal(inRatio(10_000_000_000, 10_000_000_000, 10_000_000_000), 10_000_000_000, "no digits are lost in large prices");
});

test("a price set for a later day takes effect on that day, and not before", async () => {
  const { owner, plan, standard, deluxe, night, pricesOf } = await openWithRooms();
  const { ratePlanId: corporate } = await owner.do("property.addRatePlan", {
    name: "Corporate", roomTypeIds: [standard, deluxe], price: { roomTypeId: standard, priceKobo: 28_000 * NAIRA },
  });
  assert.deepEqual(only(await pricesOf(corporate, 1), deluxe), [44_000]);

  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 40_000 * NAIRA, from: night(2) });
  await owner.do("property.setRatePlanPrice", { ratePlanId: corporate, price: { roomTypeId: deluxe, priceKobo: 50_000 * NAIRA }, from: night(3) });
  assert.deepEqual(only(await pricesOf(plan, 4), standard), [35_000, 35_000, 40_000, 40_000], "a plan at the types' own prices follows");
  assert.deepEqual(only(await pricesOf(corporate, 4), standard), [28_000, 28_000, 28_000, 36_364]);
  assert.deepEqual(only(await pricesOf(corporate, 4), deluxe), [44_000, 44_000, 38_500, 50_000]);

  const [type] = (await owner.read("property/roomTypes")).body.items;
  assert.deepEqual([type.priceKobo, type.later], [35_000 * NAIRA, [{ from: night(2), priceKobo: 40_000 * NAIRA }]]);
  for (const [name, input] of [
    ["property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 100, from: night(-1) }],
    ["property.setRatePlanPrice", { ratePlanId: plan, price: null, from: night(-1) }],
    ["property.setNightPrices", { ratePlanId: plan, squares: [{ roomTypeId: standard, night: night(-1) }], priceKobo: 100 }],
    ["property.setNightRules", { squares: [{ roomTypeId: standard, night: night(-1) }], isClosed: true, minNights: 1 }],
  ] as const) assert.equal(await owner.refused(name, input), "IN_THE_PAST", name);
});

test("one night has its own price until that is taken away", async () => {
  const { owner, plan, standard, deluxe, night, pricesOf } = await openWithRooms();
  const squares = [{ roomTypeId: standard, night: night(1) }, { roomTypeId: deluxe, night: night(2) }];
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares, priceKobo: 60_000 * NAIRA });
  assert.deepEqual(only(await pricesOf(plan, 3), standard), [35_000, 60_000, 35_000]);
  assert.deepEqual((await pricesOf(plan, 3)).filter(({ isOwnPrice }) => isOwnPrice).length, 2);
  const oneBad = [{ roomTypeId: standard, night: night(5) }, { roomTypeId: "nothing", night: night(5) }];
  assert.equal(await owner.refused("property.setNightPrices", { ratePlanId: plan, squares: oneBad, priceKobo: 100 }), "NO_SUCH_ROOM_TYPE");
  await owner.do("property.setNightPrices", { ratePlanId: plan, squares, priceKobo: null });
  assert.deepEqual(only(await pricesOf(plan, 6), standard), Array(6).fill(35_000));
});

test("plans: a new type joins those that cover every type; one can be changed, turned off and removed", async () => {
  const { owner, plan, standard, deluxe, night } = await openWithRooms();
  const add = (input: object) => owner.send("property.addRatePlan", { price: null, ...input });
  const { body } = await add({ name: "Suites only", roomTypeIds: [deluxe] });
  assert.equal((await add({ name: "suites ONLY", roomTypeIds: [deluxe] })).body.error.code, "NAME_TAKEN");
  const { roomTypeId: studio } = await owner.do("property.addRoomType", { name: "Studio", priceKobo: 100 });
  const plans = async () => (await owner.read("property/ratePlans")).body.items;
  assert.deepEqual((await plans()).map(({ roomTypeIds }: any) => roomTypeIds), [[standard, deluxe, studio], [deluxe]]);

  const quote = async () => (await owner.read(`property/quote?ratePlanId=${plan}&roomTypeId=${standard}&from=${night(0)}&nights=1`)).body.problem;
  assert.equal(await quote(), null);
  const { version } = (await plans())[0];
  const change = { ratePlanId: plan, version, name: "Rack rate", roomTypeIds: [standard], isOn: false };
  await owner.do("property.changeRatePlan", change);
  assert.equal(await owner.refused("property.changeRatePlan", change), "CHANGED");
  assert.match(await quote(), /This rate plan is off/);
  await owner.do("property.removeRatePlan", { ratePlanId: body.ratePlanId });
  assert.equal(await owner.refused("property.removeRatePlan", { ratePlanId: body.ratePlanId }), "NO_SUCH_RATE_PLAN");
  assert.equal((await plans()).length, 1);
});

test("a quote: each night at its own price and tax, and why it can't be sold", async () => {
  const { owner, plan, standard, night } = await openWithRooms();
  const quote = async (nights: number, from = 0) =>
    (await owner.read(`property/quote?ratePlanId=${plan}&roomTypeId=${standard}&from=${night(from)}&nights=${nights}`)).body;
  await owner.do("property.setRoomTypePrice", { roomTypeId: standard, priceKobo: 4_000_007, from: night(1) });
  await owner.do("property.setTax", { kind: "vat", rateBp: 1000, from: night(2) });
  const { nights, netKobo, vatKobo, totalKobo, problem } = await quote(3);
  assert.deepEqual(nights, [
    { night: night(0), rateKobo: 3_500_000, vatKobo: 262_500 },
    { night: night(1), rateKobo: 4_000_007, vatKobo: 300_001 },
    { night: night(2), rateKobo: 4_000_007, vatKobo: 400_001 },
  ]);
  assert.deepEqual([netKobo, vatKobo, totalKobo, problem], [11_500_014, 962_502, 12_462_516, null]);

  const rule = (n: number, isClosed: boolean, minNights: number) =>
    owner.do("property.setNightRules", { squares: [{ roomTypeId: standard, night: night(n) }], isClosed, minNights });
  await rule(4, false, 3);
  assert.match((await quote(2, 3)).problem, /must be at least 3 nights/);
  assert.equal((await quote(3, 3)).problem, null);
  await rule(4, true, 1);
  assert.match((await quote(2, 3)).problem, /is closed to new bookings/);
  await rule(4, false, 1);
  assert.equal((await quote(2, 3)).problem, null);
});

test("prices start at ₦1, and dates end with the century: anything else is refused, and is no fault", async () => {
  const { owner, plan, standard, night } = await openWithRooms();
  const price = (priceKobo: number, from = night(0)) =>
    owner.send("property.setRatePlanPrice", { ratePlanId: plan, price: { roomTypeId: standard, priceKobo }, from });
  assert.equal((await price(99)).body.error.message, "Enter a price of at least ₦1.");
  assert.equal((await price(100, "2100-01-01")).body.error.message, "Choose a date from 2000 to 2099.");
  const ask = (path: string, from: string) => owner.read(`property/${path}?ratePlanId=${plan}&roomTypeId=${standard}&from=${from}&nights=5`);
  for (const path of ["quote", "rateCalendar", "availability"]) {
    for (const from of ["9999-12-30", "1999-12-31", "0001-01-01"]) {
      const { status, body } = await ask(path, from);
      assert.deepEqual([status, body.error?.code], [400, "INVALID_INPUT"], `${path} from ${from}`);
    }
    for (const from of ["2099-12-31", "2000-01-01"]) assert.equal((await ask(path, from)).status, 200, `${path} from ${from}`);
  }
});

test("tax: each rate from its day, later ones listed, none in the past", async () => {
  const { owner, hire, night, server } = await openWithRooms();
  const manager = (await hire("MGT")).desk;
  const set = (kind: string, rateBp: number, n: number) => manager.send("property.setTax", { kind, rateBp, from: night(n) });
  assert.equal(await (await hire("FIN")).desk.refused("property.setTax", { kind: "vat", rateBp: 0, from: night(1) }), "NOT_YOURS", "setup is not for Finance");
  assert.equal((await set("vat", 1000, 30)).status, 200);
  assert.equal((await set("vat", 1250, 30)).status, 200, "a rate still to come can be put right");
  assert.equal((await set("tourismLevy", 100, 0)).status, 200);
  assert.equal((await set("vat", 1000, -1)).body.error.code, "IN_THE_PAST");
  assert.equal((await set("vat", 2501, 1)).body.error.message, "Set a rate between 0% and 25%.");
  assert.equal((await set("consumption", 2001, 1)).body.error.code, "INVALID_INPUT");

  const rates = (n: number) => ["vat", "tourismLevy", "consumption", "withholding"].map((kind) => taxRateOn(server.db, kind as "vat", night(n)));
  assert.deepEqual(rates(29), [750, 100, 0, 200]);
  assert.deepEqual(rates(30), [1250, 100, 0, 200]);
  assert.deepEqual((await manager.read("property/taxes")).body.items[0], { kind: "vat", rateBp: 750, later: [{ from: night(30), rateBp: 1250 }] });
});

test("VAT began in February 2020 at 7.5%, and is rounded to the kobo, half up", () => {
  const db = newDatabase(tempDir());
  assert.equal(vatOn(db, 100_000, "2020-01-31"), 0);
  assert.equal(vatOn(db, 100_000, "2020-02-01"), 7_500);
  assert.equal(vatOn(db, 20, "2026-06-24"), 2);
  db.close();
});
