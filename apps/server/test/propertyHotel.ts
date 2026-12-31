import assert from "node:assert/strict";
import { addNights } from "../src/kernel/nights.ts";
import { openHotel, type Browser } from "./hotel.ts";
import { contextOf, hold } from "./smallHotel.ts";

const STANDARD = { name: "Standard", priceKobo: 3_500_000, rooms: ["101", "102"] };
const DELUXE = { name: "Deluxe", priceKobo: 5_500_000, rooms: ["201"] };

/** A hotel with two room types and the plan from setup. `night(0)` is its working day. */
export async function openWithRooms() {
  const hotel = await openHotel();
  const { owner, server } = hotel;
  await owner.do("setup.setRooms", { types: [STANDARD, DELUXE] });
  const today = (await owner.read("settings/hotel")).body.workingDay as string;
  const [standard, deluxe] = (await owner.read("property/roomTypes")).body.items.map(({ id }: { id: string }) => id) as [string, string];
  const [plan] = (await owner.read("property/ratePlans")).body.items.map(({ id }: { id: string }) => id) as [string];
  const roomIds = Object.fromEntries((await owner.read("property/rooms")).body.items
    .map(({ number, id }: { number: string; id: string }) => [number, id])) as Record<string, string>;

  const night = (n: number) => addNights(today, n);
  /** Holds nights for a booking with this id. */
  const book = (bookingId: string, roomTypeId: string, from: number, nights: number, roomId: string | null = null) =>
    hold(contextOf(server.db, today), {
      bookingId, roomTypeId, nights: Array.from({ length: nights }, (_, i) => ({ night: night(from + i), rateKobo: 1, roomId })),
    });
  const pricesOf = async (ratePlanId: string, nights: number, desk: Browser = owner) =>
    (await desk.read(`property/rateCalendar?ratePlanId=${ratePlanId}&from=${today}&nights=${nights}`)).body.items as
      { roomTypeId: string; priceKobo: number; isOwnPrice: boolean; isClosed: boolean; minNights: number }[];
  const freeOf = async (roomTypeId: string, nights: number) =>
    (await owner.read(`property/availability?from=${today}&nights=${nights}`)).body.items
      .filter((item: { roomTypeId: string }) => item.roomTypeId === roomTypeId).map(({ free }: { free: number }) => free) as number[];
  return { ...hotel, today, night, standard, deluxe, plan, roomIds, book, pricesOf, freeOf };
}

export const GUEST = { name: "Ngozi Eze", phone: "0803 123 4567" };

/** The same hotel, set up and open for guests, with someone from Reservations at a desk. */
export async function openForGuests() {
  const hotel = await openWithRooms();
  const { owner, hire, today, standard, plan } = hotel;
  await owner.do("settings.setHotelName", { version: 1, name: "Palm View Lodge" });
  await owner.do("settings.setHotelDetails", { version: 2, details: { address: "12 Marina Road, Lagos" } });
  await owner.do("settings.setExtras", { version: 3, extras: [
    { name: "Breakfast", priceKobo: 450_000, per: "night" }, { name: "Fruit basket", priceKobo: 350_000, per: "stay" },
  ] });
  await owner.do("setup.setBusinessDate", { version: 4, businessDate: today });
  await owner.do("setup.finish");
  const { desk } = await hire("RSV");

  /** What the New Reservation screen sends: one Standard room tonight, unless told otherwise. */
  async function form({ guest = GUEST, ...rest }: Record<string, unknown> = {}) {
    const input = { guest, roomTypeId: standard, ratePlanId: plan, arrival: today, nights: 1, adults: 1, source: "Phone", ...rest };
    const { arrival, nights, roomTypeId, ratePlanId } = input;
    const { body } = await desk.read(`property/quote?ratePlanId=${ratePlanId}&roomTypeId=${roomTypeId}&from=${arrival}&nights=${nights}`);
    return { totalKobo: body.totalKobo as number, ...input };
  }
  const reserve = async (choices?: Record<string, unknown>) =>
    (await desk.do("reservations.createBooking", await form(choices))) as { bookingId: string; number: string; guestId: string };
  const whyNot = async (choices?: Record<string, unknown>) => {
    const { status, body } = await desk.send("reservations.createBooking", await form(choices));
    assert.notEqual(status, 200, "it was booked");
    return body.error;
  };
  const show = async (bookingId: string) => (await desk.read(`reservations/booking?bookingId=${bookingId}`)).body.booking;
  return { ...hotel, desk, form, reserve, whyNot, show };
}
