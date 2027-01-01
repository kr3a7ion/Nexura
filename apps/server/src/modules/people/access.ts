import type { Level, Role } from "@hms/contract/people/departments";
import { readCookie } from "../../http/cookies.ts";
import type { Db } from "../../kernel/db.ts";
import type { Access } from "../../runner/access.ts";
import { accessOfRole, departmentsOn, screensOf } from "./screens.ts";
import { DEVICE_COOKIE, hashToken, SESSION_COOKIE } from "./sessions.ts";

interface SessionRow {
  sessionId: string;
  personId: string;
  deviceId: string | null;
  role: Role;
  level: Level;
  department: string;
  mustChange: 0 | 1;
}

/** Works out who sent a request, and what they may open, from what the database says now. */
export function createAccess(db: Db, now: () => number): Omit<Access, "tabletOf"> {
  const findDevice = db.prepare("SELECT id FROM devices WHERE token_hash = ? AND removed_at IS NULL").pluck();
  const findSession = db.prepare(`
    SELECT s.id AS sessionId, s.person_id AS personId, s.device_id AS deviceId,
           u.role, u.must_change AS mustChange, p.level, p.department
    FROM sessions s JOIN users u ON u.person_id = s.person_id JOIN staff p ON p.id = s.person_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND p.left_on IS NULL`);
  const blocksOf = db.prepare("SELECT screen FROM person_blocks WHERE person_id = ?").pluck();

  const deviceOf: Access["deviceOf"] = (request) => {
    const token = readCookie(request, DEVICE_COOKIE);
    return token ? (findDevice.get(hashToken(token)) as string | undefined) ?? null : null;
  };

  return {
    deviceOf,
    identify(request) {
      const token = readCookie(request, SESSION_COOKIE);
      const row = token && (findSession.get(hashToken(token), now()) as SessionRow | undefined);
      // A session that began on a registered device is worth nothing elsewhere.
      if (!row || (row.deviceId && row.deviceId !== deviceOf(request))) return null;

      const { role, personId } = row;
      const ofRole = accessOfRole(db, role);
      const on = departmentsOn(db);
      const departments = ofRole.departments.filter((id) => on.includes(id));
      const closed = [...ofRole.closedScreens, ...(blocksOf.all(personId) as string[])];
      return { ...row, mustChange: row.mustChange === 1, departments, screens: screensOf(role, departments, closed) };
    },
  };
}
