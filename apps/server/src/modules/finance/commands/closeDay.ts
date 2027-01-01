import * as contract from "@hms/contract/finance/days";
import { businessDate, hotelDay } from "../../../kernel/businessDate.ts";
import { managerClosedDay, waitsForManager } from "../../../kernel/clock.ts";
import { addNights, sayNight } from "../../../kernel/nights.ts";
import { handle } from "../../../runner/handler.ts";
import { keepRoomsClosed } from "../../property/public.ts";
import { changeHotel } from "../../settings/public.ts";
import { blockersOf, closesFrom, journalOf, nightsToCharge, owedOn, roomsOn, sayBlockers } from "../days.ts";
import { postNights } from "../entries.ts";

export const closeDay = handle(contract.closeDay, ({ day }, context) => {
  const { db, now, person, changed, refuse } = context;
  const open = businessDate(db);
  if (day !== open) throw refuse("ALREADY_CLOSED", open === null ? "The hotel is not set up yet." : `The books are on ${sayNight(open)}.`);
  const isManager = person.role === "MGT";
  if (!isManager && waitsForManager(db)) throw refuse("NOT_YOURS", "Someone confirmed the time of the server computer. A manager closes the next day, and checks the date.");
  if (now < closesFrom(day)) throw refuse("TOO_EARLY", `${sayNight(day)} can be closed from midnight.`);
  const blockers = blockersOf(db, day);
  if (blockers.length > 0) throw refuse("BLOCKED", `${sayNight(day)} can't be closed yet. ${sayBlockers(blockers)}`, { details: { blockers } });

  for (const [bookingId, nights] of Map.groupBy(nightsToCharge(db, day), (each) => each.bookingId)) {
    postNights(context, bookingId, nights.map(({ night }) => night));
  }
  const journal = journalOf(db, day);
  const add = db.prepare("INSERT INTO journal_lines (day, part, account, debit_kobo, credit_kobo) VALUES (@day, @part, @account, @debitKobo, @creditKobo)");
  for (const line of journal) add.run({ ...line, day });
  const next = addNights(day, 1);
  const { sold, toSell } = roomsOn(db, day);
  const closed = { day, closedBy: person.personId, isLate: hotelDay(now) > next, sold, toSell, owedKobo: owedOn(db, day) };
  db.prepare(`
    INSERT INTO business_days (day, closed_at, closed_by, is_late, rooms_sold, rooms_to_sell, owed_kobo)
    VALUES (@day, @now, @closedBy, @isLate, @sold, @toSell, @owedKobo)`).run({ ...closed, now, isLate: closed.isLate ? 1 : 0 });
  const after = { ...closed, journal };
  changed({ topic: "days", record: "businessDay", id: day, version: 1, before: null, after, central: after });
  changeHotel(context, () => db.prepare("UPDATE hotel SET business_date = ?").run(next));
  keepRoomsClosed(db, next);
  if (isManager) managerClosedDay(db);
  return { businessDate: next };
});
