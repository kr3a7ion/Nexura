import crypto from "node:crypto";
import fs from "node:fs";
import type { Logger } from "pino";
import { businessDate } from "../kernel/businessDate.ts";
import type { Db } from "../kernel/db.ts";
import { beginSeries } from "../kernel/numbers.ts";
import { immediateTransaction } from "../kernel/tx.ts";
import { addAuditLine, lastLine } from "./audit.ts";

export interface Epoch {
  readonly id: string;
  /** Notes the last audit line outside the database. Call it after every commit, before answering. */
  mark(): void;
}

interface Mark {
  epoch: string;
  n: number;
  hash: string;
}

/** Always the same length, so writing over the old mark cannot leave a half-empty file after a power cut. */
const writeMark = ({ epoch, n, hash }: Mark) => `${epoch} ${String(n).padStart(12, "0")} ${hash}\n`;

function readMark(file: string): Mark | null {
  if (!fs.existsSync(file)) return null;
  const [, epoch, n, hash] = /^(\S{36}) (\d{12}) ([0-9a-f]{64})\n$/.exec(fs.readFileSync(file, "utf8")) ?? [];
  return epoch && n && hash ? { epoch, n: Number(n), hash } : null;
}

export const currentEpoch = (db: Db) =>
  db.prepare("SELECT epoch FROM epochs ORDER BY n DESC LIMIT 1").pluck().get() as string | undefined;

/** True when the database holds the very line the mark names. An older or a different copy does not. */
function continues(db: Db, mark: Mark | null): boolean {
  if (!mark || mark.epoch !== currentEpoch(db)) return false;
  return db.prepare("SELECT 1 FROM audit_log WHERE n = ? AND hash = ?").get(mark.n, mark.hash) !== undefined;
}

/** Starts a new life of the database. Everyone signs in again, tablets are paired again, numbers get other letters, screens load everything again, and so will central. */
function beginEpoch(db: Db, at: number, isFirst: boolean): void {
  const epoch = crypto.randomUUID();
  immediateTransaction(db, () => {
    const afterSeq = db.prepare("SELECT coalesce(max(seq), 0) FROM sqlite_sequence WHERE name = 'outbox'").pluck().get();
    db.prepare("INSERT INTO epochs (epoch, started_at, after_seq) VALUES (?, ?, ?)").run(epoch, at, afterSeq);
    db.exec("DELETE FROM outbox; DELETE FROM events; DELETE FROM sessions;");
    // What happened at the desks since this copy was made is not known. So no tablet may go on with an old card.
    db.prepare("UPDATE sign_requests SET state = 'ended', sealed_card = NULL WHERE state IN ('sent', 'reading')").run();
    db.prepare("UPDATE sign_tablets SET ended_at = ? WHERE ended_at IS NULL").run(at);
    db.prepare("UPDATE sign_desks SET code_hash = NULL, code_until = NULL, code_by = NULL, version = version + 1").run();
    if (!isFirst) beginSeries(db, at);
    addAuditLine(db, {
      at, businessDate: businessDate(db), epoch, command: "server.newEpoch",
      personId: null, deviceId: null, requestId: null, record: null, recordId: null, before: null, after: null,
    });
  });
}

/**
 * Finds out whether this database carries on where the server stopped. If someone put back an
 * older copy, it starts a new epoch, so that nothing from the lost time is taken for granted.
 */
export function openEpoch(db: Db, markFile: string, log: Logger, now: number): Epoch {
  const isNew = currentEpoch(db) === undefined;
  if (isNew || !continues(db, readMark(markFile))) {
    beginEpoch(db, now, isNew);
    if (!isNew) log.warn("this is not the database the server stopped with, so a new epoch begins");
  }

  const id = currentEpoch(db)!;
  function mark(): void {
    try {
      const fd = fs.openSync(markFile, fs.constants.O_WRONLY | fs.constants.O_CREAT);
      const length = fs.writeSync(fd, writeMark({ epoch: id, ...lastLine(db) }), 0);
      // If damage made the file longer, the rest would make every start look like a restore.
      fs.ftruncateSync(fd, length);
      fs.closeSync(fd);
    } catch (err) {
      // The change is saved, so its answer must not become an error.
      log.error({ err }, "could not write the mark beside the database");
    }
  }
  mark();
  return { id, mark };
}
