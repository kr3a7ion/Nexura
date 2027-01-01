import type { Db } from "../../kernel/db.ts";

/** The newest restore. `to` is the time the hotel went back to. */
export const lastRestore = (db: Db) => (db.prepare("SELECT at, restored_to AS 'to', by_name AS 'by' FROM restores ORDER BY n DESC LIMIT 1").get() ?? null) as
  { at: number; to: number; by: string } | null;
