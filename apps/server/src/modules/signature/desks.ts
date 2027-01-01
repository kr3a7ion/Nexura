// Which device guests sign on at each desk, and the tablets that are paired with one.
import crypto from "node:crypto";
import type { desk as deskRead, SIGN_DEVICES } from "@hms/contract/signature/signing";
import type { z } from "zod";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export type SignDevice = (typeof SIGN_DEVICES)[number];
type Changing = Pick<Context, "db" | "now" | "changed">;

const SILENT_MS = 35_000;

export const nameOfDesk = (db: Db, deskId: string) =>
  db.prepare("SELECT name FROM devices WHERE id = ? AND removed_at IS NULL").pluck().get(deskId) as string | undefined;

interface PairedTablet { id: string; name: string; pairedAt: number; seenAt: number; battery: number | null }

export const tabletAt = (db: Db, deskId: string) => db.prepare(`
  SELECT id, name, paired_at AS pairedAt, seen_at AS seenAt, battery FROM sign_tablets WHERE desk_id = ? AND ended_at IS NULL`)
  .get(deskId) as PairedTablet | undefined;

/** What the screens show of a desk. Without its tablet, guests sign on the desk's screen. */
export function signingAt(db: Db, deskId: string, now: number): Pick<z.output<typeof deskRead.result>, "signsOn" | "tablet"> {
  const set = db.prepare("SELECT signs_on FROM sign_desks WHERE desk_id = ?").pluck().get(deskId) as SignDevice | undefined;
  const tablet = tabletAt(db, deskId);
  return {
    signsOn: !set || (set === "tablet" && !tablet) ? "screen" : set,
    tablet: tablet ? { name: tablet.name, pairedAt: tablet.pairedAt, isSilent: now - tablet.seenAt > SILENT_MS, battery: tablet.battery } : null,
  };
}

/** Reports something at a desk, to its own screens, its tablet and IT. The id is the desk's, so each knows whether it is theirs. */
export function reportDesk({ db, changed }: Pick<Changing, "db" | "changed">, deskId: string, after: object): void {
  const version = db.prepare("INSERT INTO sign_desks (desk_id) VALUES (?) ON CONFLICT DO UPDATE SET version = version + 1 RETURNING version")
    .pluck().get(deskId) as number;
  changed({ topic: "signing", record: "signDesk", id: deskId, version, before: null, after });
}

/** "Reception 1 tablet", and then "Reception 1 tablet 2", so that an old signature names the tablet it was made on. */
export function nameTablet(db: Db, deskId: string): string {
  const desk = nameOfDesk(db, deskId)!;
  // Also those of an earlier computer with this name.
  const earlier = db.prepare("SELECT count(*) FROM sign_tablets t JOIN devices d ON d.id = t.desk_id WHERE lower(d.name) = lower(?)").pluck().get(desk) as number;
  return earlier === 0 ? `${desk} tablet` : `${desk} tablet ${earlier + 1}`;
}

/** Its token is worth nothing from now on, its live stream ends, and a card that is out on it is taken back. */
export function endTablet(context: Changing, deskId: string): boolean {
  const { db, now } = context;
  const tablet = tabletAt(db, deskId);
  if (!tablet) return false;
  const out = openRequestAt(db, deskId);
  if (out?.tabletId === tablet.id) endRequest(context, out, "cancelled");
  db.prepare("UPDATE sign_tablets SET ended_at = ? WHERE id = ?").run(now, tablet.id);
  reportDesk(context, deskId, { unpaired: tablet.id });
  return true;
}

/** For a desk that is removed from the devices. */
export function closeDesk(context: Changing, deskId: string): void {
  endTablet(context, deskId);
  const out = openRequestAt(context.db, deskId);
  if (out) endRequest(context, out, "cancelled");
  context.db.prepare("UPDATE sign_desks SET code_hash = NULL, code_until = NULL, code_by = NULL WHERE desk_id = ?").run(deskId);
}

interface OutRequest { id: string; deskId: string | null; tabletId: string | null }

/** The card that waits for a signature at a desk. */
export const openRequestAt = (db: Db, deskId: string) => db.prepare(`
  SELECT id, desk_id AS deskId, tablet_id AS tabletId FROM sign_requests WHERE desk_id = ? AND state IN ('sent', 'reading')`)
  .get(deskId) as OutRequest | undefined;

/** Takes a card back, if nobody has signed it yet. Nothing of the guest stays in the request. */
export function endRequest(context: Pick<Changing, "db" | "changed">, { id, deskId }: Omit<OutRequest, "tabletId">, state: "cancelled" | "ended"): void {
  const { changes } = context.db.prepare("UPDATE sign_requests SET state = ?, sealed_card = NULL WHERE id = ? AND state IN ('sent', 'reading')").run(state, id);
  if (changes > 0 && deskId !== null) reportDesk(context, deskId, { requestId: id, state });
}

/** Without letters and digits that look alike. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newCode = () => Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join("");
