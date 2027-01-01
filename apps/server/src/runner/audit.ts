import crypto from "node:crypto";
import type { Db } from "../kernel/db.ts";

export interface AuditEntry {
  at: number;
  /** The day the books were on before it. */
  businessDate: string | null;
  epoch: string;
  command: string;
  personId: string | null;
  deviceId: string | null;
  requestId: string | null;
  record: string | null;
  recordId: string | null;
  before: string | null;
  after: string | null;
}

/** Column names, in the order they are hashed. The order must never change. */
const HASHED = [
  "n", "at", "epoch", "command", "person_id", "device_id", "request_id",
  "record", "record_id", "before", "after", "business_date", "previous_hash",
] as const;
type Row = Record<(typeof HASHED)[number], string | number | null> & { n: number; hash: string };

const hashOf = (row: Omit<Row, "hash">) =>
  crypto.createHash("sha256").update(JSON.stringify(HASHED.map((column) => row[column]))).digest("hex");

export function lastLine(db: Db): { n: number; hash: string } {
  const row = db.prepare("SELECT n, hash FROM audit_log ORDER BY n DESC LIMIT 1").get();
  return (row as { n: number; hash: string } | undefined) ?? { n: 0, hash: "" };
}

/** Adds a line that holds the hash of the line before it. Call it inside the transaction it describes. */
export function addAuditLine(db: Db, entry: AuditEntry): void {
  const previous = lastLine(db);
  const row = {
    n: previous.n + 1,
    at: entry.at,
    epoch: entry.epoch,
    command: entry.command,
    person_id: entry.personId,
    device_id: entry.deviceId,
    request_id: entry.requestId,
    record: entry.record,
    record_id: entry.recordId,
    before: entry.before,
    after: entry.after,
    business_date: entry.businessDate,
    previous_hash: previous.hash,
  };
  db.prepare(`INSERT INTO audit_log (${HASHED.join(", ")}, hash) VALUES (${HASHED.map((c) => `@${c}`).join(", ")}, @hash)`)
    .run({ ...row, hash: hashOf(row) });
}

/** The first line that was edited, or that follows a removed one. Null when the log is whole. */
export function findBrokenLine(db: Db): number | null {
  let previous = { n: 0, hash: "" };
  for (const row of db.prepare("SELECT * FROM audit_log ORDER BY n").iterate() as IterableIterator<Row>) {
    if (row.n !== previous.n + 1 || row.previous_hash !== previous.hash || row.hash !== hashOf(row)) return row.n;
    previous = row;
  }
  return null;
}
