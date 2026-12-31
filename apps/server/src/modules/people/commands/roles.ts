import type { Role } from "@hms/contract/people/departments";
import * as contract from "@hms/contract/people/roles";
import type { AppError } from "../../../kernel/appError.ts";
import type { Identity } from "../../../runner/access.ts";
import type { Change } from "../../../runner/changes.ts";
import type { Db } from "../../../kernel/db.ts";
import { handle } from "../../../runner/handler.ts";
import { accessOfRole } from "../screens.ts";

interface Changing {
  db: Db;
  now: number;
  person: Identity;
  changed(change: Change): void;
  refuse(code: "NOT_YOURS" | "ALWAYS_OPEN", message: string): AppError;
}

/** Only managers change what a role opens, and never their own, so nobody can give themselves more. */
function changeRole({ db, now, person, changed, refuse }: Changing, role: Role, write: () => void): void {
  if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes these settings.");
  if (role === "MGT") throw refuse("ALWAYS_OPEN", "Managers always open every department and screen.");
  const before = accessOfRole(db, role);
  write();
  const version = db.prepare("UPDATE roles SET version = version + 1, updated_at = ? WHERE id = ? RETURNING version")
    .pluck().get(now, role) as number;
  const after = accessOfRole(db, role);
  changed({ topic: "roles", record: "role", id: role, version, before, after, central: after });
}

const setRoleDepartment = handle(contract.setRoleDepartment, ({ role, department, isOpen }, context) => {
  changeRole(context, role, () => {
    context.db.prepare("INSERT OR REPLACE INTO role_departments (role, department, is_open) VALUES (?, ?, ?)")
      .run(role, department, isOpen ? 1 : 0);
  });
  return {};
});

const setRoleScreen = handle(contract.setRoleScreen, ({ role, screen, isOpen }, context) => {
  changeRole(context, role, () => {
    const sql = isOpen
      ? "DELETE FROM role_closed_screens WHERE role = ? AND screen = ?"
      : "INSERT OR IGNORE INTO role_closed_screens (role, screen) VALUES (?, ?)";
    context.db.prepare(sql).run(role, screen);
  });
  return {};
});

export const roleHandlers = [setRoleDepartment, setRoleScreen];
