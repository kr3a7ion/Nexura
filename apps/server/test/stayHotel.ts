import { afterEach, vi } from "vitest";
import { timeOn } from "../src/kernel/businessDate.ts";
import { openHotelKey } from "../src/kernel/hotelKey.ts";
import { addNights } from "../src/kernel/nights.ts";
import { openForBills } from "./billHotel.ts";
import { atDesk } from "./desk.ts";
import { GUEST } from "./propertyHotel.ts";

const DAY = "2026-06-24";
export const ID_CARD = { type: "NIN", number: "70123456789", isSeen: true };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Moves the clock of the whole test. The books stay on the day they were on, since nobody closes it. */
export const at = (day: number, time: string) => { vi.setSystemTime(timeOn(addNights(DAY, day), time)); };

/** The hotel of the bill tests at three in the afternoon, with a front desk. `run` and `read` also work on later days, when everyone's sign-in has run out. */
export async function openForStays(creditLimitKobo?: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: timeOn(DAY, "15:00") });
  const hotel = await openForBills(creditLimitKobo);
  const { server, ownerId, roomIds, hire, owner, standard, plan } = hotel;
  for (const { id, number } of (await owner.read("property/rooms")).body.items) roomIds[number] = id;
  const { desk: front, personId: frontId, username, password } = await hire("FD");
  /** On a later day, for what only a real desk does. */
  const frontSignsIn = () => front.signIn(username, password);
  hotel.aDayPasses();
  openHotelKey(server.db, server.dataDir);
  const { run, read } = atDesk(server.db, ownerId);

  const see = (bookingId: string) => read("reservations.booking", { bookingId }).booking;
  const billOf = (folioId: string) => read("finance.bill", { folioId }).bill;
  const own = (bookingId: string) => billOf(see(bookingId).bills[0].folioId);
  const freeOf = (roomTypeId: string, from: number, nights: number) => read("property.availability", { from: hotel.night(from), nights }).items
    .filter((item: any) => item.roomTypeId === roomTypeId).map(({ free }: any) => free) as number[];
  /** What the Check-in screen sends. The guest pays all that is left on their own bill. */
  function arriving(bookingId: string, { room = "101", ...choices }: Record<string, any> = {}) {
    const { version, adults, children, totalKobo: before } = see(bookingId);
    const roomId = roomIds[room]!;
    const offer = read("frontOffice.roomsFor", { bookingId }).items.find((each: any) => each.roomId === roomId);
    const totalKobo = offer?.totalKobo ?? before;
    const dueKobo = own(bookingId).dueKobo + totalKobo - before;
    return {
      bookingId, version, guest: GUEST, adults, children, roomId, idCard: ID_CARD, signature: "paper", totalKobo,
      payments: dueKobo > 0 ? [{ amountKobo: dueKobo, method: "cash" }] : [], ...choices,
    };
  }
  const checkIn = (bookingId: string, choices?: Record<string, any>) => run("frontOffice.checkIn", arriving(bookingId, choices));
  const checkOut = (bookingId: string, overdueReason?: string) => run("frontOffice.checkOut", { bookingId, overdueReason });
  /** A guest who is in the house, and has paid. */
  const inHouse = async ({ room, ...choices }: Record<string, any> = {}) => {
    const { bookingId } = await hotel.reserve(choices);
    checkIn(bookingId, { room });
    return bookingId;
  };
  const walkingIn = ({ room = "101", nights = 1, ...choices }: Record<string, any> = {}) => {
    const input = { guest: GUEST, roomTypeId: standard, ratePlanId: plan, nights, adults: 1, extras: [] as string[], roomId: roomIds[room], idCard: ID_CARD, signature: "paper", ...choices };
    const { workingDay } = read("frontOffice.today", {});
    const { totalKobo } = read("property.quote", { ratePlanId: plan, roomTypeId: input.roomTypeId, from: workingDay, nights });
    return { totalKobo, payments: [{ amountKobo: totalKobo, method: "cash" }], ...input };
  };
  const quoteOf = (name: "extendQuote" | "earlyQuote", bookingId: string, rest: object = {}) => read(`frontOffice.${name}`, { bookingId, ...rest }).quote;
  const extend = (bookingId: string, nights: number, choices: object = {}) => run("frontOffice.extendStay", {
    bookingId, version: see(bookingId).version, nights, totalKobo: quoteOf("extendQuote", bookingId, { nights }).totalKobo, ...choices,
  });
  const leaveEarly = (bookingId: string, choices: object = {}) => run("frontOffice.leaveEarly", {
    bookingId, version: see(bookingId).version, reason: "Called home", totalKobo: quoteOf("earlyQuote", bookingId).totalKobo, ...choices,
  });
  /** What the whole stay costs after a move to this room, as the screen shows it. */
  const priceIn = (bookingId: string, room: string): number =>
    read("frontOffice.roomsFor", { bookingId }).items.find(({ number }: any) => number === room)?.totalKobo ?? see(bookingId).totalKobo;
  const moveTo = (bookingId: string, room: string, choices: object = {}) => run("frontOffice.moveRoom", {
    bookingId, version: see(bookingId).version, roomId: roomIds[room], reason: "Noisy lift", totalKobo: priceIn(bookingId, room), ...choices,
  });
  const payAll = (bookingId: string) => {
    const { id: folioId, dueKobo } = own(bookingId);
    return run("finance.takePayment", { folioId, payments: [{ amountKobo: dueKobo, method: "cash" }], dueKobo });
  };
  const keysOf = (bookingId: string) => read("security.keys", { bookingId }).items as any[];
  /** The code that a guest has now, as the desk sees it. */
  const codeOf = async (bookingId: string) =>
    (await front.do("security.showCode", { keyId: keysOf(bookingId).find(({ kind, endedAt }) => kind === "code" && !endedAt).id })).code as string;
  const roomNow = (room: string) => read("frontOffice.rooms", {}).items.find(({ number }: any) => number === room);
  const cleaner = atDesk(server.db, frontId, "HK");
  const version = (room: string) => read("housekeeping.rooms", {}).items.find(({ number }: any) => number === room).version;
  const clean = (name: string, room: string, who = cleaner, input: object = {}) => who.run(`housekeeping.${name}`, { roomId: roomIds[room], version: version(room), ...input });
  /** Takes the room through every state up to this one, as people would. */
  const setCleaning = (room: string, state: "dirty" | "cleaning" | "clean" | "inspected") => {
    clean("cleanAgain", room);
    if (state !== "dirty") clean("startCleaning", room);
    if (state === "clean" || state === "inspected") clean("finishCleaning", room);
    if (state === "inspected") clean("inspectRoom", room, { run, read }, { failed: [] });
  };
  return {
    ...hotel, front, frontId, frontSignsIn, run, read, see, billOf, own, freeOf, arriving, checkIn, checkOut, inHouse, walkingIn, quoteOf, extend, leaveEarly, priceIn, moveTo, payAll, keysOf, codeOf, roomNow, setCleaning, clean,
  };
}
