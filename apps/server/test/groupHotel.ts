import { group as groupRead } from "@hms/contract/reservations/groups";
import type { Browser } from "./hotel.ts";
import { openForGuests } from "./propertyHotel.ts";

/** An amount with its VAT. */
export const VAT = (kobo: number) => Math.round(kobo * 1.075);
export const PRIVATE = { name: "Adeyemi Wedding", organizer: "Bolu Adeyemi", phone: "0803 555 2233", email: "bolu@adeyemi.ng", notes: "Bridal suite by 14:00" };

/** The hotel of the bookings tests, with ten more Standard rooms: twelve in all. */
export async function openForGroups() {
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
  const payFor = async (groupId: string, payment: object) => {
    const { folioId } = await showGroup(groupId);
    const { bill } = (await desk.read(`finance/bill?folioId=${folioId}`)).body;
    return desk.do("finance.takePayment", { folioId, payments: [payment], dueKobo: bill.dueKobo });
  };
  const countOn = async (n: number, roomTypeId = standard) => {
    const { items } = (await desk.read(`property/availability?from=${night(n)}&nights=1`)).body;
    const { booked, held, free } = items.find((item: any) => item.roomTypeId === roomTypeId);
    return [booked, held, free];
  };
  return { ...hotel, block, holdGroup, guestForm, pickUp, showGroup, payFor, countOn };
}
