import type { Db } from "../../kernel/db.ts";
import type { Lock } from "./backupFile.ts";

export const folderOf = (db: Db) => db.prepare("SELECT folder FROM backup_settings").pluck().get() as string | null;

interface RescueCode {
  id: number;
  sealedKey: Buffer;
  lock: Lock;
  madeAt: number;
  /** A name. */
  by: string;
  confirmedAt: number | null;
}

function findCode(db: Db, where: string): RescueCode | null {
  const row = db.prepare(`
    SELECT r.id, r.sealed_key AS sealedKey, r.rescue_lock AS lock, r.made_at AS madeAt, s.name AS "by", r.confirmed_at AS confirmedAt
    FROM rescue_codes r JOIN staff s ON s.id = r.made_by WHERE ${where} ORDER BY r.id DESC LIMIT 1`).get() as Omit<RescueCode, "lock"> & { lock: string } | undefined;
  return row ? { ...row, lock: JSON.parse(row.lock) } : null;
}

/** The code that backups are made for. */
export const codeInUse = (db: Db) => findCode(db, "r.confirmed_at IS NOT NULL");
/** A newer one that the owner has not typed back. */
export const waitingCode = (db: Db) => findCode(db, "r.confirmed_at IS NULL");
