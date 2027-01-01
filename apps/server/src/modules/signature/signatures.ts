// The signature of a stay.
import crypto from "node:crypto";
import { SIGNED_REFUSALS, type SignedBy } from "@hms/contract/signature/signing";
import { Secret } from "@hms/contract/secret";
import type { Db } from "../../kernel/db.ts";
import { seal } from "../../kernel/hotelKey.ts";
import type { Context } from "../../runner/handler.ts";
import { freeze, hashOf, openCard, says, type CardDetails } from "./cards.ts";

/** How long a signature waits for its check-in. */
export const UNUSED_MS = 24 * 60 * 60_000;

/** Ties the signature to the stay that has just begun. `card` is the stay as it became, so the guest signed exactly this. */
export function useSignature({ db, now, person, deviceId, changed, refuse }: Context<typeof SIGNED_REFUSALS>, bookingId: string, signed: SignedBy, card: CardDetails): void {
  if (signed === "paper") {
    const id = crypto.randomUUIDv7();
    const text = new Secret(freeze(card));
    const cardHash = hashOf(text.reveal());
    db.prepare(`
      INSERT INTO signatures (id, booking_id, method, sealed_card, card_hash, asked_at, signed_at, taken_by, desk_id) VALUES (?, ?, 'paper', ?, ?, ?, ?, ?, ?)`)
      .run(id, bookingId, seal(db, text), cardHash, now, now, person.personId, deviceId);
    changed({ topic: "signing", record: "signature", id, version: 1, before: null, after: { bookingId, method: "paper", cardHash } });
    return;
  }
  const { signatureId } = signed;
  const found = db.prepare("SELECT sealed_card AS sealedCard, card_hash AS cardHash FROM signatures WHERE id = ? AND booking_id IS NULL AND signed_at > ?").get(signatureId, now - UNUSED_MS) as
    { sealedCard: Buffer; cardHash: string } | undefined;
  if (!found) throw refuse("NO_SUCH_SIGNATURE", "That signature can't be used any more. Ask the guest to sign again.", { field: "signature" });
  if (!says(openCard(db, found.sealedCard, found.cardHash).reveal(), card)) {
    throw refuse("SIGNATURE_STALE", "Something on the card changed after the guest signed it. Ask them to sign again, or choose Paper.", { field: "signature" });
  }
  db.prepare("UPDATE signatures SET booking_id = ? WHERE id = ?").run(bookingId, signatureId);
  changed({ topic: "signing", record: "signature", id: signatureId, version: 2, before: { bookingId: null }, after: { bookingId } });
}

interface StaySignature {
  method: "tablet" | "pad" | "screen" | "paper";
  drawing: string | null;
  askedAt: number;
  shownAt: number | null;
  signedAt: number;
  takenBy: string;
  desk: string | null;
  tablet: string | null;
  cardHash: string;
  card: Secret;
}

/** How the guest of a stay signed, or null. */
export const signedOn = (db: Db, bookingId: string) =>
  (db.prepare("SELECT method FROM signatures WHERE booking_id = ?").pluck().get(bookingId) as StaySignature["method"] | undefined) ?? null;

export function signatureOf(db: Db, bookingId: string): StaySignature | undefined {
  const row = db.prepare(`
    SELECT g.method, g.drawing, g.asked_at AS askedAt, g.shown_at AS shownAt, g.signed_at AS signedAt, s.name AS takenBy, d.name AS desk, t.name AS tablet, g.card_hash AS cardHash, g.sealed_card AS sealedCard
    FROM signatures g JOIN staff s ON s.id = g.taken_by LEFT JOIN devices d ON d.id = g.desk_id LEFT JOIN sign_tablets t ON t.id = g.tablet_id WHERE g.booking_id = ?`).get(bookingId) as (Omit<StaySignature, "card"> & { sealedCard: Buffer }) | undefined;
  if (!row) return undefined;
  const { sealedCard, ...signature } = row;
  return { ...signature, card: openCard(db, sealedCard, row.cardHash) };
}
