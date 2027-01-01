import crypto from "node:crypto";
import * as contract from "@hms/contract/signature/signing";
import { Secret } from "@hms/contract/secret";
import type { Db } from "../../../kernel/db.ts";
import { handle, handlePrepared, type Context, type Handler } from "../../../runner/handler.ts";
import { DEVICE_MS, endSession, hashToken, newToken } from "../../people/public.ts";
import { readHotel } from "../../settings/public.ts";
import { endTablet, nameOfDesk, nameTablet, newCode, reportDesk, tabletAt } from "../desks.ts";
import { cancelRequest, isAskedHere, keepSignature, noteShown, putTo } from "../requests.ts";
import { TABLET_COOKIE } from "../tabletAccess.ts";

const PAIR_MS = 5 * 60_000;
const MINUTE_MS = 60_000;
/** For the whole hotel. There are a million million codes, so a code can't be found by trying. */
const WRONG_A_MINUTE = 10;

/** IT or a manager, for a computer that is registered. */
function deskName({ db, person, refuse }: Context<{ NOT_YOURS: 403; NO_SUCH_DEVICE: 404 }>, deskId: string): string {
  if (person.role !== "IT" && person.role !== "MGT") throw refuse("NOT_YOURS", "Only IT or a manager looks after devices.");
  const name = nameOfDesk(db, deskId);
  if (name === undefined) throw refuse("NO_SUCH_DEVICE", "There is no such device.");
  return name;
}

const setDeskSigning = handle(contract.setDeskSigning, ({ deskId, signsOn }, context) => {
  const { db, refuse } = context;
  deskName(context, deskId);
  if (signsOn === "tablet" && !tabletAt(db, deskId)) throw refuse("NO_TABLET", "Pair a tablet with this desk first.");
  if (signsOn === "pad") throw refuse("PAD_NOT_READY", "Signature pads can't be connected yet.");
  reportDesk(context, deskId, { signsOn });
  db.prepare("UPDATE sign_desks SET signs_on = ? WHERE desk_id = ?").run(signsOn, deskId);
  return {};
});

const makePairCode = handle(contract.makePairCode, ({ deskId }, context) => {
  const { db, now, person } = context;
  deskName(context, deskId);
  const code = newCode();
  const until = now + PAIR_MS;
  reportDesk(context, deskId, { hasPairCode: true });
  db.prepare("UPDATE sign_desks SET code_hash = ?, code_until = ?, code_by = ? WHERE desk_id = ?").run(hashToken(code), until, person.personId, deskId);
  return { code: new Secret(code), until };
});

const findCode = (db: Db, code: Secret) => db.prepare("SELECT desk_id AS deskId, code_until AS until, code_by AS madeBy FROM sign_desks WHERE code_hash = ?")
  .get(hashToken(code.reveal())) as { deskId: string; until: number; madeBy: string } | undefined;

const pairTablet = handlePrepared(
  contract.pairTablet,
  async ({ code }, { db, now, refuse }) => {
    // Before the transaction, so that a refusal does not undo the count.
    db.prepare("DELETE FROM sign_code_tries WHERE at <= ? OR at > ?").run(now - MINUTE_MS, now);
    if (db.prepare("SELECT count(*) FROM sign_code_tries").pluck().get() as number >= WRONG_A_MINUTE) {
      throw refuse("TOO_MANY_TRIES", "Too many wrong codes were typed. Wait a minute, then try again.");
    }
    if (!findCode(db, code)) db.prepare("INSERT INTO sign_code_tries (at) VALUES (?)").run(now);
  },
  ({ code }, context) => {
    const { db, now, refuse, actAs, setCookie } = context;
    const found = findCode(db, code);
    if (!found) throw refuse("WRONG_CODE", "That code is not right. Check it on the desk's screen.", { field: "code" });
    const { deskId, until, madeBy } = found;
    if (now >= until) throw refuse("CODE_ENDED", "That code has run out. Ask for a new one.", { field: "code" });
    // IT may have been signed in on it. Whoever holds the tablet must not be.
    endSession(context);
    endTablet(context, deskId);
    const id = crypto.randomUUIDv7();
    const token = newToken();
    db.prepare("INSERT INTO sign_tablets (id, desk_id, name, token_hash, paired_at, paired_by, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, deskId, nameTablet(db, deskId), hashToken(token.reveal()), now, madeBy, now);
    db.prepare("UPDATE sign_desks SET code_hash = NULL, code_until = NULL, code_by = NULL WHERE desk_id = ?").run(deskId);
    actAs(madeBy);
    setCookie(TABLET_COOKIE, token, DEVICE_MS);
    reportDesk(context, deskId, { paired: id });
    return { desk: nameOfDesk(db, deskId)!, hotel: readHotel(db).name };
  },
);

const unpairTablet = handle(contract.unpairTablet, ({ deskId }, context) => {
  deskName(context, deskId);
  if (!endTablet(context, deskId)) throw context.refuse("NO_TABLET", "No tablet is paired with this desk.");
  return {};
});

const cancelSigning = handle(contract.cancelSigning, ({ requestId }, context) => {
  cancelRequest(context, requestId);
  return {};
});

const reportShown = handle(contract.reportShown, ({ requestId }, context) => {
  noteShown(context, requestId, putTo(context.tablet.tabletId));
  return {};
});

const submitSignature = handle(contract.submitSignature, (input, context) => keepSignature(context, input, putTo(context.tablet.tabletId)));

const signOnScreen = handle(contract.signOnScreen, (input, context) =>
  keepSignature(context, input, (request) => request.device === "screen" && isAskedHere(context)(request)));

export const signingHandlers: Handler[] = [
  setDeskSigning, makePairCode, pairTablet, unpairTablet, cancelSigning, reportShown, submitSignature, signOnScreen,
];
