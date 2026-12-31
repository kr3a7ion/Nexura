import type { AppError, Extra } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";

export interface Hotel {
  id: string;
  name: string;
  version: number;
  setUpAt: number | null;
  departmentsOn: string[];
}

export function readHotel(db: Db): Hotel {
  const row = db.prepare(`
    SELECT id, name, version, set_up_at AS setUpAt,
           (SELECT json_group_array(id ORDER BY id) FROM departments WHERE is_on = 1) AS departmentsOn
    FROM hotel`).get() as Omit<Hotel, "departmentsOn"> & { departmentsOn: string };
  return { ...row, departmentsOn: JSON.parse(row.departmentsOn) };
}

/** Refuses a form that was opened before someone else's change. */
export function mustBeCurrent(
  { db, refuse }: { db: Db; refuse(code: "CHANGED", message: string, extra: Extra): AppError }, version: number,
): void {
  const current = readHotel(db);
  if (current.version === version) return;
  throw refuse("CHANGED", "Someone else changed the hotel's details.", {
    details: { current: { name: current.name, version: current.version } },
  });
}

/** Changes the hotel's own row, or what belongs to it. */
export function changeHotel({ db, now, changed }: Pick<Context, "db" | "now" | "changed">, write: () => void): { version: number } {
  const { id: _, version: __, ...before } = readHotel(db);
  write();
  db.prepare("UPDATE hotel SET version = version + 1, updated_at = ?").run(now);
  const { id, version, ...after } = readHotel(db);
  changed({ topic: "hotel", record: "hotel", id, version, before, after, central: after });
  return { version };
}
