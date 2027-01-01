import * as contract from "@hms/contract/housekeeping/lostFound";
import crypto from "node:crypto";
import type { AppError } from "../../../kernel/appError.ts";
import type { Db } from "../../../kernel/db.ts";
import { nextNumber } from "../../../kernel/numbers.ts";
import type { Identity } from "../../../runner/access.ts";
import { handle, type Context } from "../../../runner/handler.ts";
import { mayBeSame } from "../../approvals/public.ts";
import { lastGuestIn } from "../../security/public.ts";
import { addStep, addValue, answerAsk, askWitness, findItem, openAsks, type Ask, type FoundItem, type Step } from "../foundItems.ts";
import { cleansRooms, isCleaner, worksHere } from "../staff.ts";

const logFoundItem = handle(contract.logFoundItem, (input, context) => {
  const { db, now, person, refuse } = context;
  const { description, category, roomId, area, storage } = input;
  const foundBy = input.foundBy ?? person.personId;
  const foundAt = input.foundAt ?? now;
  if (roomId !== null && !db.prepare("SELECT 1 FROM rooms WHERE id = ?").get(roomId)) throw refuse("NO_SUCH_ROOM", "There is no such room.");
  if (!worksHere(db, foundBy)) throw refuse("NO_SUCH_PERSON", "Choose someone who works here.", { field: "foundBy" });
  if (foundAt > now) throw refuse("NOT_YET", "That time has not come yet.", { field: "foundAt" });
  // Also one who has moved to another room since.
  const bookingId = roomId === null ? undefined : lastGuestIn(db, roomId, foundAt);
  const id = crypto.randomUUIDv7();
  const number = `LF-${nextNumber(db, "found item").text}`;
  db.prepare(`
    INSERT INTO found_items (id, number, description, category, room_id, area, booking_id, found_at, found_by, logged_at, logged_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, number, description, category, roomId, area, bookingId ?? null, foundAt, foundBy, now, person.personId);
  addValue(context, id, input.isValuable || contract.ALWAYS_VALUABLE.includes(category), "");
  addStep(context, id, { kind: "kept", storage }, person.personId);
  return { itemId: id, number };
});

type Found = { db: Db; refuse(code: "NO_SUCH_ITEM" | "ALREADY_GONE", message: string): AppError };

function getKept({ db, refuse }: Found, itemId: string): FoundItem {
  const item = findItem(db, itemId);
  if (!item) throw refuse("NO_SUCH_ITEM", "There is no such item.");
  if (item.state !== "kept") throw refuse("ALREADY_GONE", `${item.number} is no longer here: it was ${item.state}.`);
  return item;
}

type TakingOut = Pick<Context, "db" | "now" | "person" | "changed"> & { refuse(code: keyof typeof contract.returnFoundItem.refusals, message: string, extra?: object): AppError };

function getToTakeOut(context: TakingOut, itemId: string): FoundItem {
  if (cleansRooms(context.person)) throw context.refuse("NOT_YOURS", "The front desk or a supervisor gives out what was found.");
  return getKept(context, itemId);
}

/** Does it, or asks the witness to confirm it. */
function takeOut(context: TakingOut, item: FoundItem, witnessId: string | null, step: Step) {
  const { db, now, person, refuse } = context;
  const { id, number, isValuable, valuedBy, valuedAt } = item;
  if (witnessId === null) {
    if (isValuable) throw refuse("WITNESS_NEEDED", `${number} is valuable. Ask someone to watch, and to confirm it on their own account.`, { field: "witnessId" });
    // Otherwise one person could call a ring a scarf, and give it to nobody.
    if (step.kind !== "kept" && mayBeSame(db, valuedBy, valuedAt, person.personId, now)) {
      throw refuse("WITNESS_NEEDED", `It was you who said that ${number} is not valuable, so someone else confirms what you do with it.`, { field: "witnessId" });
    }
    addStep(context, id, step, person.personId);
    return { isWaiting: false };
  }
  // A cleaner is not shown what was found or who gets it.
  if (!worksHere(db, witnessId) || isCleaner(db, witnessId)) throw refuse("WRONG_WITNESS", "Choose someone who works here and does not clean rooms.", { field: "witnessId" });
  mustBeOther(context, { askedBy: person.personId, askedAt: now }, witnessId);
  askWitness(context, id, step, witnessId);
  return { isWaiting: true };
}

function mustBeOther({ db, now, refuse }: { db: Db; now: number; refuse(code: "WRONG_WITNESS", message: string, extra?: object): AppError }, { askedBy, askedAt }: Pick<Ask, "askedBy" | "askedAt">, witnessId: string): void {
  if (mayBeSame(db, askedBy, askedAt, witnessId, now)) {
    throw refuse("WRONG_WITNESS", "Whoever asks can't be their own witness, and may have made that account or given it its password. Choose someone else.", { field: "witnessId" });
  }
}

const moveFoundItem = handle(contract.moveFoundItem, ({ itemId, witnessId, storage }, context) => takeOut(context, getToTakeOut(context, itemId), witnessId, { kind: "kept", storage }));

const returnFoundItem = handle(contract.returnFoundItem, ({ itemId, witnessId, ...receiver }, context) =>
  takeOut(context, getToTakeOut(context, itemId), witnessId, { kind: "returned", ...receiver }));

const sendFoundItem = handle(contract.sendFoundItem, ({ itemId, witnessId, ...receiver }, context) =>
  takeOut(context, getToTakeOut(context, itemId), witnessId, { kind: "sent", ...receiver }));

const throwAwayFoundItem = handle(contract.throwAwayFoundItem, ({ itemId, witnessId, reason }, context) => {
  const { now, person, refuse } = context;
  const item = getToTakeOut(context, itemId);
  // Not from when it was found, because whoever logs it says when that was.
  const from = item.loggedAt + contract.KEEP_DAYS * 24 * 60 * 60_000;
  if (now < from) throw refuse("TOO_EARLY", `${item.number} is kept for ${contract.KEEP_DAYS} days, in case the guest asks.`, { details: { from } });
  if (item.isValuable && person.role !== "MGT") throw refuse("MANAGER_NEEDED", `${item.number} is valuable, so a hotel manager decides what is done with it.`);
  return takeOut(context, item, witnessId, { kind: "thrown away", reason });
});

const setFoundItemValue = handle(contract.setFoundItemValue, ({ itemId, isValuable, reason }, context) => {
  const item = getKept(context, itemId);
  if (!isValuable && context.person.role !== "MGT") throw context.refuse("MANAGER_NEEDED", "Only a hotel manager can say that it is not valuable.");
  if (item.isValuable !== (isValuable ? 1 : 0)) addValue(context, itemId, isValuable, reason);
  return {};
});

/** What this person was named for, and can still answer. */
function getAsk({ db, now, person, refuse }: { db: Db; now: number; person: Identity; refuse(code: "NOT_WAITING", message: string): AppError }, askId: string): Ask {
  const ask = openAsks(db, now).find(({ id, witness }) => id === askId && witness === person.personId);
  if (!ask) throw refuse("NOT_WAITING", "This does not wait for you any more. If you still see the item, let them ask again.");
  return ask;
}

const confirmFoundItem = handle(contract.confirmFoundItem, ({ askId }, context) => {
  const ask = getAsk(context, askId);
  mustBeOther(context, ask, ask.witness);
  answerAsk(context, ask, "confirmed");
  addStep(context, ask.itemId, ask.step, ask.askedBy, ask.witness);
  return {};
});

const declineFoundItem = handle(contract.declineFoundItem, ({ askId }, context) => {
  answerAsk(context, getAsk(context, askId), "declined");
  return {};
});

export const lostFoundHandlers = [logFoundItem, moveFoundItem, returnFoundItem, sendFoundItem, throwAwayFoundItem, setFoundItemValue, confirmFoundItem, declineFoundItem];
