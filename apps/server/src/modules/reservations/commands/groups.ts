import crypto from "node:crypto";
import * as contract from "@hms/contract/reservations/groups";
import type { z } from "zod";
import { withToday } from "../../../kernel/businessDate.ts";
import { holdForGroup, releaseGroupRooms, type GroupNight } from "../../../kernel/heldRooms.ts";
import { addNights, nightsBetween, sayNight } from "../../../kernel/nights.ts";
import { nextNumber } from "../../../kernel/numbers.ts";
import { mustBeOnSale } from "../../../kernel/roomNights.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { groupFolioOf, openFolio, postedMoney } from "../../finance/public.ts";
import { quoteStay, shortStayProblem } from "../../property/public.ts";
import { changeGroup as change, getCurrentGroup, getOpenGroup, paidByGroup, priceOf, quoteInGroup, reportGroup, type Group } from "../groups.ts";
import { mustBeSetUp, mustCost, placeBooking } from "../newBooking.ts";

type Block = Pick<z.output<typeof contract.holdGroup.input>, "arrival" | "nights" | "ratePlanId" | "rooms" | "cutoff" | "totalKobo">;
type Holding = Context<Pick<typeof contract.holdGroup.refusals, Exclude<keyof typeof contract.holdGroup.refusals, "NOT_SET_UP">>> & { today: string };

/** The rooms to hold with their prices. `before` is the group as it is: what it still holds stays as it was agreed. */
function priceBlock(context: Holding, block: Block, before: Group | null): GroupNight[] {
  const { db, today, refuse } = context;
  const { arrival, nights, ratePlanId, rooms, cutoff } = block;
  const all = nightsBetween(arrival, addNights(arrival, nights));
  for (const { roomTypeId } of rooms) mustBeOnSale(context, roomTypeId, arrival, all.at(-1)!);
  if (cutoff < today || cutoff > arrival) {
    throw refuse("WRONG_CUTOFF", `Choose a cut-off from ${sayNight(today)} to the day of arrival.`, { field: "cutoff" });
  }
  const isShorter = before !== null && nights < nightsBetween(before.arrival, before.departure).length;

  const priced = rooms.flatMap(({ roomTypeId, rooms: held }) => {
    const agreed = new Map(before?.ratePlanId === ratePlanId
      ? before.rooms.filter((each) => each.roomTypeId === roomTypeId && each.releasedAt === null).map((each) => [each.night, each]) : []);
    // More rooms on a night still held join at its agreed price (section 5.4).
    const kept = all.filter((night) => agreed.has(night));
    const quote = kept.length < all.length ? quoteStay(db, { ratePlanId, roomTypeId, from: arrival, nights }, kept) : null;
    // Otherwise a group could hold three nights, and then keep one.
    const problem = quote?.problem ?? (isShorter ? shortStayProblem(db, roomTypeId, kept, nights) : null);
    if (problem) throw refuse("NOT_FOR_SALE", problem);
    return all.map((night, i) => ({ night, roomTypeId, held, rateKobo: agreed.get(night)?.rateKobo ?? quote!.nights[i]!.rateKobo }));
  });
  mustCost(context, priceOf(db, priced), block.totalKobo);
  return priced;
}

const holdGroup = handle(contract.holdGroup, (input, context) => {
  const { db, now, person } = context;
  mustBeSetUp(context);
  const holding = withToday(context);
  const rooms = priceBlock(holding, input, null);
  const id = crypto.randomUUIDv7();
  const number = `GRP-${String(nextNumber(db, "group")).padStart(3, "0")}`;
  const { rooms: _, nights, totalKobo: __, ...group } = input;
  db.prepare(`
    INSERT INTO groups (id, number, name, kind, organizer, phone, email, stage, contract, rooms_paid_by, deposit_pct, notes,
                        arrival, departure, rate_plan_id, cutoff, created_at, created_by, updated_at)
    VALUES (@id, @number, @name, @kind, @organizer, @phone, @email, @stage, @contract, @roomsPaidBy, @depositPct, @notes,
            @arrival, @departure, @ratePlanId, @cutoff, @now, @by, @now)`)
    .run({ ...group, id, number, departure: addNights(group.arrival, nights), now, by: person.personId });
  holdForGroup(holding, id, rooms);
  openFolio(context, { groupId: id, number: `FO-${number}` });
  reportGroup(context, id, null);
  return { groupId: id, number };
});

const changeGroup = handle(contract.changeGroup, ({ version, ...input }, context) => {
  const { db, now } = context;
  const group = getCurrentGroup(withToday(context), { groupId: input.groupId, version });
  const after = change(context, group, () => db.prepare(`
    UPDATE groups SET name = @name, kind = @kind, organizer = @organizer, phone = @phone, email = @email, notes = @notes, stage = @stage,
      contract = @contract, rooms_paid_by = @roomsPaidBy, deposit_pct = @depositPct WHERE id = @groupId`).run(input));
  return { version: after.version };
});

const changeGroupRooms = handle(contract.changeGroupRooms, (input, context) => {
  const { db, now, refuse } = context;
  const holding = withToday(context);
  const group = getCurrentGroup(holding, input);
  if (group.arrival < holding.today) throw refuse("HAS_ARRIVED", `This group was due on ${sayNight(group.arrival)}. Book any more rooms one by one.`);
  const rooms = priceBlock(holding, input, group);
  const { groupId, arrival, nights, ratePlanId, cutoff } = input;
  const { version } = change(context, group, () => {
    db.prepare("UPDATE groups SET arrival = ?, departure = ?, rate_plan_id = ?, cutoff = ? WHERE id = ?")
      .run(arrival, addNights(arrival, nights), ratePlanId, cutoff, groupId);
    holdForGroup(holding, groupId, rooms);
  });
  return { version };
});

const pickUpGroupRoom = handle(contract.pickUpGroupRoom, ({ groupId, ...input }, context) => {
  const { ratePlanId } = getOpenGroup(context, groupId);
  const { roomTypeId, arrival, nights } = input;
  const quote = quoteInGroup(context.db, groupId, { ratePlanId, roomTypeId, from: arrival, nights });
  const paidNights = paidByGroup(context.db, groupId, roomTypeId, nightsBetween(arrival, addNights(arrival, nights)));
  return placeBooking(context, { ...input, ratePlanId }, quote, { id: groupId, paidNights });
});

const releaseGroup = handle(contract.releaseGroup, (input, context) => {
  const { db, now, refuse } = context;
  const group = getCurrentGroup(withToday(context), input);
  const { version } = change(context, group, () => {
    if (!releaseGroupRooms(db, group.id, now)) throw refuse("NOTHING_HELD", "This group holds no more rooms.");
  });
  return { version };
});

const cancelGroup = handle(contract.cancelGroup, (input, context) => {
  const { db, now, refuse } = context;
  const group = getCurrentGroup(withToday(context), input);
  const booked = db.prepare("SELECT count(*) FROM bookings WHERE group_id = ? AND status NOT IN ('cancelled', 'no show')").pluck().get(group.id) as number;
  if (booked > 0) throw refuse("HAS_BOOKINGS", `${booked} of this group's guests ${booked === 1 ? "is" : "are"} booked. Cancel those bookings first.`);
  const { version } = change(context, group, () => {
    releaseGroupRooms(db, group.id, now);
    db.prepare("UPDATE groups SET cancelled_at = ?, cancel_reason = ? WHERE id = ?").run(now, input.reason, group.id);
  });
  return { version, owedBackKobo: Math.max(0, -postedMoney(db, { folioId: groupFolioOf(db, group.id).id }).dueKobo) };
});

export const groupHandlers = [holdGroup, changeGroup, changeGroupRooms, pickUpGroupRoom, releaseGroup, cancelGroup];
