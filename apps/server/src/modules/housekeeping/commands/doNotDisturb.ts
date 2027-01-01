import * as contract from "@hms/contract/housekeeping/doNotDisturb";
import type { AppError } from "../../../kernel/appError.ts";
import type { Db } from "../../../kernel/db.ts";
import { handle } from "../../../runner/handler.ts";
import { mayBeSame, openRequest, withdrawRequest, type Approvable } from "../../approvals/public.ts";
import { addCheck, turnOff, turnOn, undisturbedIn, type Undisturbed } from "../doNotDisturb.ts";
import { addEntry, askedInVain, changeEntry, end, entryOfApproval, findEntry, isOpen, latestEntry, needsReview, stateOf, type Entry } from "../entries.ts";
import { worksHere } from "../staff.ts";

type Refusing<Code extends string> = { db: Db; now: number; refuse(code: Code, message: string, extra?: object): AppError };

function getUndisturbed({ db, now, refuse }: Refusing<"NOT_ON">, roomId: string): Undisturbed {
  const guest = undisturbedIn(db, roomId, now);
  if (!guest) throw refuse("NOT_ON", "Do not disturb is off for that room. Staff can go in as usual.");
  return guest;
}

/** The stay in that room. */
function getGuest({ db, refuse }: Refusing<"NO_GUEST">, roomId: string): string {
  const bookingId = db.prepare("SELECT id FROM bookings WHERE room_id = ? AND status = 'in house'").pluck().get(roomId) as string | undefined;
  if (!bookingId) throw refuse("NO_GUEST", "Nobody is staying in that room.");
  return bookingId;
}

const setDoNotDisturb = handle(contract.setDoNotDisturb, ({ roomId, isOn, until, reason }, context) => {
  const { db, now, person, refuse } = context;
  const { personId } = person;
  const bookingId = getGuest(context, roomId);
  if (isOn && until !== null && until <= now) throw refuse("TIME_PASSED", "That time has passed. Choose a later one.", { field: "until" });
  const current = undisturbedIn(db, roomId, now);
  // Its time was up a moment ago, before the job ran.
  if (!current) turnOff(context, bookingId, "off", null);
  // An earlier end is turning it off too, only later.
  else if (!isOn || (until !== null && until < (current.until ?? Infinity))) {
    if (askedInVain(db, bookingId, personId, current.since)) throw refuse("ASKED_BY_THEM", "You asked to go in and no manager said yes, so you can't turn this off. If the guest wants it off, a colleague does it.");
    if (reason.length < 5) throw refuse("REASON_NEEDED", "Say why, such as: the guest told me at the door.", { field: "reason" });
    turnOff(context, bookingId, "off", { personId, reason });
  }
  if (isOn) turnOn(context, { bookingId, roomId }, until);
  return {};
});

const recordWelfareCheck = handle(contract.recordWelfareCheck, ({ roomId, outcome, note }, context) => {
  addCheck(context, getGuest(context, roomId), roomId, outcome, note);
  return {};
});

const asking = handle(contract.askToEnter, (input, context) => {
  const { db, now, refuse } = context;
  const { roomId, why, reason } = input;
  const { bookingId } = getUndisturbed(context, roomId);
  const last = latestEntry(db, bookingId);
  if (last && isOpen(last, now)) throw refuse("ALREADY_ASKED", "Someone has already asked to go into that room.");
  if (last?.answer === "declined" && last.saw === reason) throw refuse("NOTHING_NEW", "A manager said no to this. Write what has changed since then.", { field: "reason" });
  const number = db.prepare("SELECT number FROM rooms WHERE id = ?").pluck().get(roomId) as string;
  const approvalId = openRequest(context, {
    kind: "room entry", command: contract.askToEnter.name, input, subject: bookingId, department: null, folioId: null, amountKobo: null,
    detail: `Enter room ${number} while Do not disturb is on`, reason,
  });
  addEntry(context, { bookingId, roomId, why, saw: reason, approvalId, inDanger: 0, enteredAt: null });
  return { approvalId };
});

/** When a manager says yes, nothing happens yet: two people may go in now. */
export const askToEnter: Approvable = {
  ...asking,
  carryOut(_input, { db, now, refuse }, approvalId) {
    const entry = entryOfApproval(db, approvalId!)!;
    // Its time can be up before the job ends the request.
    if (undisturbedIn(db, entry.roomId, now)?.bookingId !== entry.bookingId) throw refuse("NOT_ON", "Do not disturb is off now. Staff can go in as usual.");
  },
};

const enterInDanger = handle(contract.enterInDanger, ({ roomId }, context) => {
  const { db, now, person, refuse } = context;
  const { bookingId } = getUndisturbed(context, roomId);
  const last = latestEntry(db, bookingId);
  if (!last || !isOpen(last, now)) return { entryId: addEntry(context, { bookingId, roomId, why: null, saw: null, approvalId: null, inDanger: 1, enteredAt: now }) };
  if (last.enteredAt !== null) throw refuse("ALREADY_INSIDE", "Staff are in that room already.");
  if (last.answer === "waiting") withdrawRequest(context, last.approvalId!);
  changeEntry(context, last, { inDanger: 1, enteredAt: now, enteredBy: person.personId });
  return { entryId: last.id };
});

function mustWorkHere({ db, refuse }: Refusing<"NO_SUCH_PERSON">, people: readonly string[]): void {
  for (const personId of people) if (!worksHere(db, personId)) throw refuse("NO_SUCH_PERSON", "Choose two people who work here.", { field: "people", details: { personId } });
}

const goIn = handle(contract.goIn, ({ entryId, people }, context) => {
  const { db, now, person, refuse } = context;
  const entry = findEntry(db, entryId);
  if (!entry || stateOf(entry, now) !== "approved") throw refuse("NOT_APPROVED", "There is no approval for this any more. Ask a manager again.");
  mustWorkHere(context, people);
  changeEntry(context, entry, { enteredAt: now, enteredBy: person.personId, firstPerson: people[0], secondPerson: people[1] });
  return {};
});

const recordEntry = handle(contract.recordEntry, ({ entryId, people: told, found, note }, context) => {
  const { db, now, person, refuse } = context;
  const entry = findEntry(db, entryId);
  if (!entry || stateOf(entry, now) !== "inside") throw refuse("NOT_INSIDE", "This has been recorded already, or nobody went in.");
  const people = entry.firstPerson === null ? told : [entry.firstPerson, entry.secondPerson!];
  if (people === null) throw refuse("PEOPLE_NEEDED", "Say which two people went in.", { field: "people" });
  if (entry.firstPerson === null) mustWorkHere(context, people);
  changeEntry(context, entry, { firstPerson: people[0], secondPerson: people[1], found, note, recordedAt: now, recordedBy: person.personId });
  if (found === "well") addCheck(context, entry.bookingId, entry.roomId, "well", "Staff went in.");
  return {};
});

const cancelEntry = handle(contract.cancelEntry, ({ entryId }, context) => {
  const entry = findEntry(context.db, entryId);
  if (!entry || !["waiting", "approved"].includes(stateOf(entry, context.now))) throw context.refuse("NOT_OPEN", "This request has already ended.");
  end(context, entry, "cancelled");
  return {};
});

/** Who did something in it with their own account, and when. */
const doers = ({ askedBy, askedAt, enteredBy, enteredAt, recordedBy, recordedAt }: Entry) =>
  [[askedBy, askedAt], [enteredBy, enteredAt], [recordedBy, recordedAt]] as [string, number][];

const reviewEntry = handle(contract.reviewEntry, ({ entryId, note }, context) => {
  const { db, now, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager reviews this.");
  const entry = findEntry(db, entryId);
  if (!entry || !needsReview(entry)) throw refuse("NOTHING_TO_REVIEW", "There is nothing to review here.");
  const tookPart = [entry.firstPerson, entry.secondPerson].includes(person.personId) || doers(entry).some(([id, at]) => mayBeSame(db, id, at, person.personId, now));
  if (tookPart) throw refuse("TOOK_PART", "You took part, or whoever did has an account or password from you. Another manager reviews this.");
  if (entry.found === null && note.length < 5) throw refuse("NOTE_NEEDED", "Nobody wrote down what they found. Say what you know of it.", { field: "note" });
  changeEntry(context, entry, { reviewedAt: now, reviewedBy: person.personId, reviewNote: note });
  return {};
});

export const doNotDisturbHandlers = [setDoNotDisturb, recordWelfareCheck, askToEnter, enterInDanger, goIn, recordEntry, cancelEntry, reviewEntry];
