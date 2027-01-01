import * as contract from "@hms/contract/signature/signing";
import type { z } from "zod";
import { answer } from "../../runner/reader.ts";
import { readHotel } from "../settings/public.ts";
import { openCard } from "./cards.ts";
import { nameOfDesk, signingAt } from "./desks.ts";
import { isOpen, lastRequestAt } from "./requests.ts";

const desks = answer(contract.desks, (_query, { db, now }) => {
  const all = db.prepare("SELECT id AS deskId, name FROM devices WHERE removed_at IS NULL ORDER BY id").all() as { deskId: string; name: string }[];
  return { items: all.map((each) => ({ ...each, ...signingAt(db, each.deskId, now) })) };
});

const desk = answer(contract.desk, (_query, { db, now, person }): z.output<typeof contract.desk.result> => {
  const { deviceId } = person;
  if (!deviceId) return { desk: null, signsOn: "screen", tablet: null, request: null };
  const last = lastRequestAt(db, deviceId);
  const signature = last && db.prepare("SELECT id, drawing, signed_at AS signedAt FROM signatures WHERE request_id = ?").get(last.id) as
    { id: string; drawing: string; signedAt: number } | undefined;
  return {
    desk: { deskId: deviceId, name: nameOfDesk(db, deviceId)! },
    ...signingAt(db, deviceId, now),
    request: last ? {
      id: last.id, on: last.device, state: last.state === "signed" || isOpen(last, now) ? last.state : last.state === "cancelled" ? "cancelled" : "ended",
      cardHash: last.cardHash, askedAt: last.askedAt, until: last.until, signature: signature ?? null,
    } : null,
  };
});

const tablet = answer(contract.tablet, ({ battery }, { db, now, tablet: { tabletId, deskId } }) => {
  // No command: a line in the audit log each time a tablet says it is on would bury the rest.
  db.prepare("UPDATE sign_tablets SET seen_at = ?, battery = ? WHERE id = ?").run(now, battery ?? null, tabletId);
  const last = lastRequestAt(db, deskId);
  return {
    desk: nameOfDesk(db, deskId)!, hotel: readHotel(db).name,
    request: last && last.tabletId === tabletId && isOpen(last, now)
      ? { id: last.id, card: openCard(db, last.sealedCard!, last.cardHash).reveal(), cardHash: last.cardHash, until: last.until } : null,
  };
});

export const signingReaders = [desks, desk, tablet];
