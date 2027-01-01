import { businessDate } from "../kernel/businessDate.ts";
import type { Db } from "../kernel/db.ts";
import { immediateTransaction } from "../kernel/tx.ts";
import { addAuditLine } from "./audit.ts";
import type { Epoch } from "./epoch.ts";

/** One record a command changed. */
export interface Change {
  /** The list it belongs to. Whoever may open that list hears of it. */
  topic: string;
  record: string;
  id: string;
  /** The record's version after the change. */
  version: number;
  /** For the audit log. Null when the record is new, or gone. */
  before: object | null;
  after: object | null;
  /** The record as central keeps it. Leave it out for a record that stays in the hotel (section 7.1). */
  central?: object;
}

export interface Origin {
  at: number;
  businessDate: string | null;
  epoch: string;
  command: string;
  personId: string | null;
  deviceId: string | null;
  /** Null for work the server does by itself. */
  requestId: string | null;
}

const toJson = (value: object | null) => (value === null ? null : JSON.stringify(value));

/** Writes the audit lines, live events and outbox rows of one command. */
export function saveChanges(db: Db, origin: Origin, changes: readonly Change[]): void {
  const { at, epoch } = origin;
  const event = db.prepare("INSERT INTO events (epoch, topic, record, record_id, version, at) VALUES (?, ?, ?, ?, ?, ?)");
  const outbox = db.prepare(
    "INSERT INTO outbox (epoch, record_type, record_id, version, op, data, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );

  for (const { topic, record, id, version, before, after, central } of changes) {
    addAuditLine(db, { ...origin, record, recordId: id, before: toJson(before), after: toJson(after) });
    event.run(epoch, topic, record, id, version, at);
    if (central) outbox.run(epoch, record, id, version, after ? "save" : "delete", JSON.stringify(central), at);
  }
  // Every command leaves a line, also one that changed nothing.
  if (changes.length === 0) addAuditLine(db, { ...origin, record: null, recordId: null, before: null, after: null });
}

/** Keeps the changes a job makes, as a command's are kept. `afterCommit` wakes the live stream. */
export const saveJobs = (db: Db, epoch: Epoch, afterCommit: () => void) =>
  (kind: string, at: number, work: (changed: (change: Change) => void) => void): void => {
    const changes: Change[] = [];
    immediateTransaction(db, () => {
      work((change) => { changes.push(change); });
      if (changes.length > 0) saveChanges(db, { at, businessDate: businessDate(db), epoch: epoch.id, command: `job.${kind}`, personId: null, deviceId: null, requestId: null }, changes);
    });
    if (changes.length === 0) return;
    epoch.mark();
    afterCommit();
  };
