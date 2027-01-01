// Who can be sent to a room. Whether they are at work today comes with attendance (Part 19).
import type { Db } from "../../kernel/db.ts";
import type { Identity } from "../../runner/access.ts";

const CLEANS = "department = 'Housekeeping' AND level = 'Staff'";

export const isCleaner = (db: Db, personId: string): boolean => db.prepare(`SELECT 1 FROM staff WHERE id = ? AND left_on IS NULL AND ${CLEANS}`).get(personId) !== undefined;

export const worksHere = (db: Db, personId: string): boolean => db.prepare("SELECT 1 FROM staff WHERE id = ? AND left_on IS NULL").get(personId) !== undefined;

export const allStaff = (db: Db) => (db.prepare(`SELECT id, name, department, ${CLEANS} AS isCleaner FROM staff WHERE left_on IS NULL ORDER BY name, id`)
  .all() as { id: string; name: string; department: string; isCleaner: 0 | 1 }[]).map((each) => ({ ...each, isCleaner: each.isCleaner === 1 }));

/** A cleaner's own account is told no guest's name. */
export const cleansRooms = ({ role, level }: Pick<Identity, "role" | "level">): boolean => role === "HK" && level === "Staff";
