// A card that is out for signing, and the signature that comes back (section 10.5).
import crypto from "node:crypto";
import type { Signed, submitSignature } from "@hms/contract/signature/signing";
import { Secret } from "@hms/contract/secret";
import { seal } from "../../kernel/hotelKey.ts";
import type { Context } from "../../runner/handler.ts";
import { freeze, hashOf, type CardDetails } from "./cards.ts";
import { endRequest, openRequestAt, reportDesk, tabletAt } from "./desks.ts";

const REQUEST_MS = 10 * 60_000;

export interface Request {
  id: string;
  deskId: string | null;
  tabletId: string | null;
  device: "tablet" | "pad" | "screen";
  state: "sent" | "reading" | "signed" | "cancelled" | "ended";
  sealedCard: Buffer | null;
  cardHash: string;
  askedAt: number;
  askedBy: string;
  until: number;
  shownAt: number | null;
}

const REQUEST = `
  SELECT id, desk_id AS deskId, tablet_id AS tabletId, device, state, sealed_card AS sealedCard, card_hash AS cardHash, asked_at AS askedAt,
         asked_by AS askedBy, until, shown_at AS shownAt FROM sign_requests`;

const findRequest = (db: Context["db"], id: string) => db.prepare(`${REQUEST} WHERE id = ?`).get(id) as Request | undefined;
export const lastRequestAt = (db: Context["db"], deskId: string) =>
  db.prepare(`${REQUEST} WHERE desk_id = ? ORDER BY asked_at DESC, rowid DESC LIMIT 1`).get(deskId) as Request | undefined;

export const isOpen = ({ state, until }: Request, now: number) => (state === "sent" || state === "reading") && now < until;

/** Freezes the card and puts it out for signing. A desk has one at a time. */
export function openRequest(context: Context<{ NO_TABLET: 409 }>, card: CardDetails, device: "tablet" | "screen") {
  const { db, now, person, deviceId: deskId, refuse } = context;
  const tablet = deskId && device === "tablet" ? tabletAt(db, deskId) : undefined;
  if (device === "tablet" && !tablet) throw refuse("NO_TABLET", "No tablet is paired with this desk. Sign on this screen, or on paper.", { field: "on" });
  const last = deskId ? openRequestAt(db, deskId) : undefined;
  if (last) endRequest(context, last, "cancelled");
  const id = crypto.randomUUIDv7();
  const text = new Secret(freeze(card));
  const cardHash = hashOf(text.reveal());
  // On its own screen the guest has the card already.
  const state = tablet ? "sent" : "reading";
  db.prepare(`
    INSERT INTO sign_requests (id, desk_id, tablet_id, device, state, sealed_card, card_hash, asked_at, asked_by, until, shown_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, deskId, tablet?.id ?? null, device, state, seal(db, text), cardHash, now, person.personId, now + REQUEST_MS, tablet ? null : now);
  if (deskId) reportDesk(context, deskId, { requestId: id, state, device, cardHash });
  return { requestId: id, cardHash, card: text, until: now + REQUEST_MS };
}

/** The request, if it is still open and was put to whoever answers. */
function answering({ db, now, refuse }: Context<{ REQUEST_ENDED: 409 }>, requestId: string, isTheirs: (request: Request) => boolean): Request {
  const request = findRequest(db, requestId);
  if (request && isTheirs(request) && isOpen(request, now)) return request;
  throw refuse("REQUEST_ENDED", "This card is no longer waiting for a signature. Ask the front desk.");
}

/** To this tablet, and not to the one that was paired before it. */
export const putTo = (tabletId: string) => (request: Request) => request.tabletId === tabletId;

export function noteShown(context: Context<{ REQUEST_ENDED: 409 }>, requestId: string, isTheirs: (request: Request) => boolean): void {
  const { id, state, deskId } = answering(context, requestId, isTheirs);
  if (state === "reading") return;
  context.db.prepare("UPDATE sign_requests SET state = 'reading', shown_at = ? WHERE id = ?").run(context.now, id);
  reportDesk(context, deskId!, { requestId: id, state: "reading" });
}

/** Keeps the signature with its card. The same request again changes nothing. */
export function keepSignature(context: Context<typeof submitSignature.refusals>, { requestId, cardHash, drawing }: Signed, isTheirs: (request: Request) => boolean) {
  const { db, now, changed, refuse } = context;
  const before = findRequest(db, requestId);
  const kept = before && isTheirs(before) && db.prepare("SELECT id FROM signatures WHERE request_id = ?").pluck().get(requestId) as string | undefined;
  if (kept) return { signatureId: kept };
  const request = answering(context, requestId, isTheirs);
  if (request.cardHash !== cardHash) throw refuse("WRONG_CARD", "The card changed. Read it again, then sign.");

  const id = crypto.randomUUIDv7();
  db.prepare(`
    INSERT INTO signatures (id, request_id, method, sealed_card, card_hash, drawing, asked_at, shown_at, signed_at, taken_by, desk_id, tablet_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, requestId, request.device, request.sealedCard, cardHash, drawing,
      request.askedAt, request.shownAt, now, request.askedBy, request.deskId, request.tabletId);
  db.prepare("UPDATE sign_requests SET state = 'signed', sealed_card = NULL WHERE id = ?").run(requestId);
  // The hashes in the chained audit log show later that neither was changed.
  changed({ topic: "signing", record: "signature", id, version: 1, before: null, after: { requestId, method: request.device, cardHash, drawingHash: hashOf(drawing) } });
  if (request.deskId) reportDesk(context, request.deskId, { requestId, state: "signed" });
  return { signatureId: id };
}

/** By the desk that asked. */
export function cancelRequest(context: Context<{ NO_SUCH_REQUEST: 404 }>, requestId: string): void {
  const { db, refuse } = context;
  const request = findRequest(db, requestId);
  if (!request || !isAskedHere(context)(request)) throw refuse("NO_SUCH_REQUEST", "This desk has no such card.");
  endRequest(context, request, "cancelled");
}

/** From this desk. On a computer that is not registered, by the same person. */
export const isAskedHere = ({ deviceId, person }: Pick<Context, "deviceId" | "person">) => (request: Request) =>
  request.deskId === deviceId && (deviceId !== null || request.askedBy === person.personId);
