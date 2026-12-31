import { ROLE_CODES } from "@hms/contract/people/departments";
import * as contract from "@hms/contract/people/reads";
import { answer } from "../../runner/reader.ts";
import { refusal } from "../../runner/refusal.ts";
import { PERSON_COLUMNS, toPerson, type Person, type PersonRow } from "./people.ts";
import { accessOfRole, departmentsOn } from "./screens.ts";

const me = answer(contract.me, (_query, { db, person }) => {
  const { personId, deviceId, role, level, department, mustChange, departments, screens } = person;
  const row = db.prepare(`
    SELECT p.name, u.username, c.person_id IS NOT NULL AS isOwner
    FROM staff p JOIN users u ON u.person_id = p.id LEFT JOIN owner_reset_codes c ON c.person_id = p.id
    WHERE p.id = ?`).get(personId) as { name: string; username: string; isOwner: 0 | 1 };
  const device = deviceId && db.prepare("SELECT id, name FROM devices WHERE id = ?").get(deviceId) as { id: string; name: string };
  return {
    personId, name: row.name, username: row.username, role, level, department, mustChange, isOwner: row.isOwner === 1,
    departments: mustChange ? [] : [...departments], screens: mustChange ? [] : [...screens], device: device || null,
  };
});

type Listed = PersonRow & { personId: string; lockedUntil: number | null };

function statusOf({ leftOn, mustChange }: Person): "Closed" | "Waiting for first sign-in" | "Active" {
  if (leftOn) return "Closed";
  return mustChange ? "Waiting for first sign-in" : "Active";
}

const staff = answer(contract.staff, ({ limit, after }, { db, now, person }) => {
  const seesAll = person.screens.has("staff-directory") || person.screens.has("user-management");
  // Everyone opens "department-levels", and who is kept from which screen is not for everyone.
  if (!seesAll && person.level !== "Manager") throw refusal("NOT_ALLOWED", "Only a department's manager sees its staff list.");
  const rows = db.prepare(`
    SELECT p.id AS personId, ${PERSON_COLUMNS},
           (SELECT max(locked_until) FROM sign_in_failures WHERE subject = p.id AND locked_until > @now) AS lockedUntil
    FROM staff p LEFT JOIN users u ON u.person_id = p.id
    WHERE p.id > @after AND (@seesAll = 1 OR (p.department = @department AND p.left_on IS NULL))
    ORDER BY p.id LIMIT @limit`)
    .all({ now, after, limit: limit + 1, seesAll: seesAll ? 1 : 0, department: person.department }) as Listed[];
  const items = rows.slice(0, limit).map(({ personId, lockedUntil, ...row }) => {
    const listed = toPerson(row);
    const { name, jobTitle, department, level, leftOn, blockedScreens, username, role } = listed;
    const account = username && role ? { username, role, status: statusOf(listed), lockedUntil } : null;
    return { personId, name, jobTitle, department, level, leftOn, blockedScreens, ...(seesAll && { account }) };
  });
  return { items, next: rows.length > limit ? items.at(-1)!.personId : null };
});

const roles = answer(contract.roles, (_query, { db }) => ({
  departmentsOn: departmentsOn(db),
  roles: ROLE_CODES.map((role) => ({ role, ...accessOfRole(db, role) })),
}));

export const peopleReaders = [me, staff, roles];
