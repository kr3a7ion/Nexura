// A group, the rooms held for it and what they cost.
import { addKobo, mulKobo, mulRate, type Kobo } from "@hms/contract/money";
import type { GroupSummary } from "@hms/contract/reservations/groups";
import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { GroupNight } from "../../kernel/heldRooms.ts";
import { addNights, nightsBetween } from "../../kernel/nights.ts";
import { heldRooms } from "../../kernel/roomCount.ts";
import { vatOn } from "../../kernel/tax.ts";
import type { Context } from "../../runner/handler.ts";
import { postedMoney, groupFolioOf } from "../finance/public.ts";
import { quoteStay, shortStayProblem, type Quote } from "../property/public.ts";
import { withoutDetails } from "../../kernel/privacy.ts";

export interface Group extends Pick<GroupSummary,
  "name" | "kind" | "stage" | "organizer" | "phone" | "email" | "notes" | "contract" | "roomsPaidBy" | "depositPct" | "arrival" | "departure" | "ratePlanId" | "cutoff"> {
  id: string;
  number: string;
  version: number;
  cancelledAt: number | null;
  cancelReason: string;
  rooms: (GroupNight & { releasedAt: number | null })[];
}

export function findGroup(db: Db, id: string): Group | undefined {
  const row = db.prepare(`
    SELECT id, number, version, name, kind, organizer, phone, email, notes, stage, contract, rooms_paid_by AS roomsPaidBy, deposit_pct AS depositPct,
           arrival, departure, rate_plan_id AS ratePlanId, cutoff, cancelled_at AS cancelledAt, cancel_reason AS cancelReason
    FROM groups WHERE id = ?`).get(id) as Omit<Group, "rooms"> | undefined;
  return row && {
    ...row,
    rooms: db.prepare(`
      SELECT night, room_type_id AS roomTypeId, held, rate_kobo AS rateKobo, released_at AS releasedAt FROM group_rooms
      WHERE group_id = ? ORDER BY night, room_type_id`).all(id) as Group["rooms"],
  };
}

type Opening = { db: Db; refuse(code: "NO_SUCH_GROUP" | "NOT_OPEN", message: string): AppError };

/** A group that was not cancelled. */
export function getOpenGroup({ db, refuse }: Opening, id: string): Group {
  const group = findGroup(db, id);
  if (!group) throw refuse("NO_SUCH_GROUP", "There is no such group.");
  if (group.cancelledAt !== null) throw refuse("NOT_OPEN", "That group was cancelled.");
  return group;
}

/** The same, for a form that was opened with this version. */
export function getCurrentGroup(
  context: { db: Db; today: string; refuse(code: "NO_SUCH_GROUP" | "NOT_OPEN" | "CHANGED", message: string, extra?: Extra): AppError },
  { groupId, version }: { groupId: string; version: number },
): Group {
  const group = getOpenGroup(context, groupId);
  if (group.version !== version) {
    throw context.refuse("CHANGED", "Someone else changed this group.", { details: { current: summaryOfGroup(context.db, group, context.today) } });
  }
  return group;
}

/** Each room type's rooms are in one line for the audit log and central, since they are the same on every night. */
const recordOf = ({ id: _, version: __, rooms, ...group }: Group, before?: Group | null) => ({
  ...withoutDetails<Omit<Group, "id" | "version" | "rooms">>(group, ["name", "organizer", "phone", "email", "notes", "cancelReason"], before),
  rooms: roomsOf(rooms), releasedAt: releasedAt(rooms),
});

export function reportGroup({ db, changed }: Pick<Context, "db" | "changed">, id: string, before: Group | null): Group {
  const group = findGroup(db, id)!;
  changed({
    topic: "nights", record: "group", id, version: group.version,
    before: before && recordOf(before), after: recordOf(group, before), central: recordOf(group),
  });
  return group;
}

/** Changes something about a group. Everything goes through here, so nothing is left out of the audit log. */
export function changeGroup(context: Pick<Context, "db" | "now" | "changed">, before: Group, write: () => void): Group {
  write();
  context.db.prepare("UPDATE groups SET version = version + 1, updated_at = ? WHERE id = ?").run(context.now, before.id);
  return reportGroup(context, before.id, before);
}

const roomsOf = (rooms: Group["rooms"]) =>
  rooms.filter(({ night }) => night === rooms[0]!.night).map(({ roomTypeId, held }) => ({ roomTypeId, rooms: held }));

/** The rooms of a group are released all at once. */
const releasedAt = (rooms: Group["rooms"]) => rooms[0]?.releasedAt ?? null;

/** What rooms cost for these nights, with tax, whoever takes them. */
export const priceOf = (db: Db, rooms: readonly GroupNight[]): Kobo =>
  addKobo(...rooms.map(({ night, held, rateKobo }) => mulKobo(rateKobo + vatOn(db, rateKobo, night), held)));

/** How many rooms the group still holds, by night and type. */
export function stillHeld(db: Db, { id, arrival, departure }: Pick<Group, "id" | "arrival" | "departure">): (night: string, roomTypeId: string) => number {
  const mine = heldRooms(db, arrival, departure).filter(({ groupId }) => groupId === id);
  return (night, roomTypeId) => mine.find((each) => each.night === night && each.roomTypeId === roomTypeId)?.rooms ?? 0;
}

/** Which of these nights the group still holds a room for. When the group pays for the rooms, those go on its bill, and no others. */
function heldFor(db: Db, group: Group, roomTypeId: string, nights: readonly string[]): string[] {
  const left = stillHeld(db, group);
  return nights.filter((night) => left(night, roomTypeId) > 0);
}

/** The nights of a new guest, or added to a guest's stay, that the group pays for. */
export function paidByGroup(db: Db, groupId: string, roomTypeId: string, nights: readonly string[]): string[] {
  const group = findGroup(db, groupId)!;
  return group.roomsPaidBy === "group" ? heldFor(db, group, roomTypeId, nights) : [];
}

/** What was agreed with the group for each of these nights, where it still holds a room. */
export function agreedRates(db: Db, groupId: string, roomTypeId: string, nights: readonly string[]): Map<string, Kobo> {
  const group = findGroup(db, groupId)!;
  const held = heldFor(db, group, roomTypeId, nights);
  return new Map(group.rooms.filter((each) => each.roomTypeId === roomTypeId && held.includes(each.night)).map(({ night, rateKobo }) => [night, rateKobo]));
}

/**
 * Prices a stay for one of the group's guests. On a night with a room still held, they pay what was agreed with the
 * group, and a rule or a price set later does not touch it. Any other night is an ordinary sale. `held` are nights
 * the guest already has: they are not priced again.
 */
export function quoteInGroup(
  db: Db, groupId: string, stay: Parameters<typeof quoteStay>[1], held: readonly string[] = [],
): Quote {
  const { roomTypeId, from, nights } = stay;
  const group = findGroup(db, groupId)!;
  const all = Array.from({ length: nights }, (_, i) => addNights(from, i));
  const promised = new Map([...agreedRates(db, groupId, roomTypeId, all)]
    .map(([night, rateKobo]) => [night, { night, rateKobo, vatKobo: vatOn(db, rateKobo, night) }]));
  // One who stays shorter than the group was promised no exception.
  const isShorter = nights < nightsBetween(group.arrival, group.departure).length;
  const wanted = all.filter((night) => !held.includes(night));
  const own = wanted.filter((night) => promised.has(night));
  const tooShort = isShorter ? shortStayProblem(db, roomTypeId, own, nights) : null;
  // The plan may be off by now. That matters only for a night the group was not promised.
  const quote = own.length < wanted.length ? quoteStay(db, stay, [...held, ...own]) : null;
  if (quote?.problem) return quote;
  return { nights: wanted.map((night) => promised.get(night) ?? quote!.nights.find((each) => each.night === night)!), problem: tooShort };
}

export function summaryOfGroup(db: Db, group: Group, today: string): GroupSummary {
  const { rooms, cancelledAt, cancelReason: _, ...rest } = group;
  const totalKobo = priceOf(db, rooms);
  const folio = groupFolioOf(db, group.id);
  const { paidKobo } = postedMoney(db, { folioId: folio.id });
  const byDates = group.departure <= today ? "departed" : group.arrival <= today ? "active" : group.stage;
  return {
    ...rest,
    status: cancelledAt === null ? byDates : "cancelled",
    nights: nightsBetween(group.arrival, group.departure).length,
    rooms: roomsOf(rooms),
    releasedAt: releasedAt(rooms),
    folioId: folio.id,
    folioNumber: folio.number,
    totalKobo,
    paidKobo,
    depositDueKobo: cancelledAt !== null ? 0 : Math.max(0, mulRate(totalKobo, group.depositPct * 100) - paidKobo),
  };
}
