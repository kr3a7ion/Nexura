import {
  DEPARTMENTS, DEPARTMENT_IDS, homeOf, OPEN_TO_ALL, SCREENS, type Department, type DepartmentId, type Role,
} from "@hms/contract/people/departments";
import type { Db } from "../../kernel/db.ts";

/**
 * The departments a role opens, whether or not the hotel has them. `changes` holds the ones a manager
 * gave it (true) or took away (false). Managers open every one.
 */
function departmentsOf(role: Role, changes: ReadonlyMap<DepartmentId, boolean>): DepartmentId[] {
  return DEPARTMENT_IDS.filter((id) => {
    const department: Department = DEPARTMENTS[id];
    return role === "MGT" || (changes.get(id) ?? department.roles.includes(role));
  });
}

/** Managers open everything: a hotel must not be able to shut itself out. */
export function screensOf(role: Role, open: readonly DepartmentId[], closed: readonly string[]): Set<string> {
  if (role === "MGT") return new Set(SCREENS);
  const screens = new Set([...open.flatMap((id): readonly string[] => DEPARTMENTS[id].screens), ...OPEN_TO_ALL]);
  for (const screen of closed) screens.delete(screen);
  return screens;
}

/** What a role opens now, apart from what the hotel has switched off. */
export function accessOfRole(db: Db, role: Role): { departments: DepartmentId[]; closedScreens: string[] } {
  const changes = db.prepare("SELECT department, is_open FROM role_departments WHERE role = ?").raw().all(role) as [DepartmentId, 0 | 1][];
  return {
    departments: departmentsOf(role, new Map(changes.map(([id, isOpen]) => [id, isOpen === 1]))),
    closedScreens: db.prepare("SELECT screen FROM role_closed_screens WHERE role = ? ORDER BY screen").pluck().all(role) as string[],
  };
}

export const departmentsOn = (db: Db) => db.prepare("SELECT id FROM departments WHERE is_on = 1").pluck().all() as DepartmentId[];

export function setDepartmentsOn(db: Db, chosen: readonly DepartmentId[]): void {
  const update = db.prepare("UPDATE departments SET is_on = ? WHERE id = ?");
  for (const id of DEPARTMENT_IDS) {
    const { core }: Department = DEPARTMENTS[id];
    update.run(core || chosen.includes(id) ? 1 : 0, id);
  }
}

/** Someone who would have no department left to open, or undefined. */
export function whoLosesDepartment(db: Db, chosen: readonly DepartmentId[]): { name: string; department: string } | undefined {
  const people = db.prepare("SELECT p.name, u.role FROM users u JOIN staff p ON p.id = u.person_id WHERE p.left_on IS NULL")
    .all() as { name: string; role: Role }[];
  for (const { name, role } of people) {
    const home = homeOf(role);
    if (home && !chosen.includes(home)) return { name, department: DEPARTMENTS[home].name };
  }
  return undefined;
}
