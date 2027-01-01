// What guests left behind. An item and its steps are only added to, and the last step says where it is.
import { WITNESS_MINUTES, type FOUND_ITEM_STATES } from "@hms/contract/housekeeping/lostFound";
import crypto from "node:crypto";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export interface FoundItem {
  id: string;
  number: string;
  isValuable: 0 | 1;
  /** Who said so last, or that it is not. */
  valuedBy: string;
  valuedAt: number;
  loggedAt: number;
  state: (typeof FOUND_ITEM_STATES)[number];
}

/** What is done with it. */
export interface Step {
  kind: FoundItem["state"];
  storage?: string;
  name?: string;
  phone?: string;
  idType?: string;
  idLastFour?: string;
  address?: string;
  reason?: string;
}

/** The last step of each item. */
export const LAST_STEP = "SELECT item_id, kind, storage FROM found_item_steps p WHERE rowid = (SELECT max(rowid) FROM found_item_steps WHERE item_id = p.item_id)";

/** The last word on whether each item is valuable. */
export const LAST_VALUE = "SELECT item_id, is_valuable, said_at, said_by FROM found_item_values v WHERE rowid = (SELECT max(rowid) FROM found_item_values WHERE item_id = v.item_id)";

export const findItem = (db: Db, id: string) => db.prepare(`
  SELECT i.id, i.number, v.is_valuable AS isValuable, v.said_by AS valuedBy, v.said_at AS valuedAt, i.logged_at AS loggedAt, l.kind AS state
  FROM found_items i JOIN (${LAST_STEP}) l ON l.item_id = i.id JOIN (${LAST_VALUE}) v ON v.item_id = i.id WHERE i.id = ?`).get(id) as FoundItem | undefined;

type Writing = Pick<Context, "db" | "now" | "person" | "changed">;

/** Who got it is private, so the audit log says only what was done, and nothing goes to central. */
const report = ({ changed, now }: Writing, itemId: string, after: object) => changed({ topic: "foundItems", record: "foundItem", id: itemId, version: now, before: null, after });

/** With a witness, `by` is whoever asked them. What still waited for a witness is over. */
export function addStep(context: Writing, itemId: string, { kind, ...step }: Step, by: string, witness: string | null = null): void {
  const { db, now } = context;
  const row = { storage: null, name: null, phone: null, idType: null, idLastFour: null, address: null, reason: null, ...step };
  db.prepare("UPDATE found_item_asks SET status = 'replaced', ended_at = ? WHERE item_id = ? AND status = 'waiting'").run(now, itemId);
  db.prepare(`
    INSERT INTO found_item_steps (id, item_id, kind, done_at, done_by, witness, storage, to_name, to_phone, id_type, id_last_four, address, reason)
    VALUES (@id, @itemId, @kind, @now, @by, @witness, @storage, @name, @phone, @idType, @idLastFour, @address, @reason)`)
    .run({ ...row, id: crypto.randomUUIDv7(), itemId, kind, now, by, witness });
  report(context, itemId, { kind, by, witness });
}

export function addValue(context: Writing, itemId: string, isValuable: boolean, reason: string): void {
  const { db, now, person } = context;
  db.prepare("INSERT INTO found_item_values (id, item_id, is_valuable, reason, said_at, said_by) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUIDv7(), itemId, isValuable ? 1 : 0, reason, now, person.personId);
  report(context, itemId, { isValuable });
}

export interface Ask {
  id: string;
  itemId: string;
  step: Step;
  askedAt: number;
  askedBy: string;
  witness: string;
}

/** Those that a witness can still answer. */
export const openAsks = (db: Db, now: number) => (db.prepare(`
  SELECT id, item_id AS itemId, step, asked_at AS askedAt, asked_by AS askedBy, witness FROM found_item_asks WHERE status = 'waiting' AND asked_at > ? ORDER BY rowid`)
  .all(now - WITNESS_MINUTES * 60_000) as (Omit<Ask, "step"> & { step: string })[]).map((ask): Ask => ({ ...ask, step: JSON.parse(ask.step) }));

/** Takes the place of what was asked before for this item. */
export function askWitness(context: Writing, itemId: string, step: Step, witness: string): void {
  const { db, now, person } = context;
  db.prepare("UPDATE found_item_asks SET status = 'replaced', ended_at = ? WHERE item_id = ? AND status = 'waiting'").run(now, itemId);
  db.prepare("INSERT INTO found_item_asks (id, item_id, step, asked_at, asked_by, witness) VALUES (?, ?, ?, ?, ?, ?)")
    .run(crypto.randomUUIDv7(), itemId, JSON.stringify(step), now, person.personId, witness);
  report(context, itemId, { asked: step.kind, witness });
}

export function answerAsk(context: Writing, { id, itemId, step }: Ask, status: "confirmed" | "declined"): void {
  context.db.prepare("UPDATE found_item_asks SET status = ?, ended_at = ? WHERE id = ?").run(status, context.now, id);
  report(context, itemId, { asked: step.kind, status });
}
