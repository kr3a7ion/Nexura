// The registration card as the guest reads it. Its text is frozen, and kept with the signature.
import crypto from "node:crypto";
import { SignCard } from "@hms/contract/signature/signing";
import { Secret } from "@hms/contract/secret";
import type { Db } from "../../kernel/db.ts";
import { unseal } from "../../kernel/hotelKey.ts";

/** What the front desk puts on a card. */
export type CardDetails = Omit<SignCard, "template" | "blind">;

export const hashOf = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/** In the same order each time, so that equal cards are equal texts. */
const write = (blind: string, { hotel, guest, phone, idType, idLastFour, adults, children, room, type, floor, from, to, nights, nightlyKobo, totalKobo, leavesBy, terms }: CardDetails) =>
  JSON.stringify({ template: 1, blind, hotel, guest, phone, idType, idLastFour, adults, children, room, type, floor, from, to, nights, nightlyKobo, totalKobo, leavesBy, terms } satisfies SignCard);

export const freeze = (card: CardDetails): string => write(crypto.randomBytes(16).toString("base64url"), card);

/** Does the frozen card say exactly this? */
export const says = (text: string, card: CardDetails): boolean => text === write(SignCard.parse(JSON.parse(text)).blind, card);

/** Fails when the card in the database is not the one that was signed. */
export function openCard(db: Db, sealed: Buffer, hash: string): Secret {
  const text = unseal(db, sealed);
  if (hashOf(text.reveal()) !== hash) throw new Error("A registration card does not match its hash.");
  return text;
}
