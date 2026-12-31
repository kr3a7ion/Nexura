import { addNights } from "../src/kernel/nights.ts";
import { holdNights } from "../src/kernel/roomNights.ts";
import { openHotel, type Browser } from "./hotel.ts";
import { contextOf } from "./smallHotel.ts";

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
  /** Holds nights the way Part 6 will. */
  const book = (bookingId: string, roomTypeId: string, from: number, nights: number, roomId: string | null = null) =>
    holdNights(contextOf(server.db, today), {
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
