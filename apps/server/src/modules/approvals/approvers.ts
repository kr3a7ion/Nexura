// Who decides for each department, besides hotel managers, who always can.
import type { Role } from "@hms/contract/people/departments";
import type { Db } from "../../kernel/db.ts";
import type { Context } from "../../runner/handler.ts";
import type { Department } from "./requests.ts";

export interface Approvers {
  roles: Role[];
  people: string[];
}

export function approversOf(db: Db, department: Department): Approvers {
  const ids = db.prepare("SELECT id FROM department_approvers WHERE department = ? AND kind = ? ORDER BY id").pluck();
  return { roles: ["MGT", ...ids.all(department, "role") as Role[]], people: ids.all(department, "person") as string[] };
}

export function saveApprovers({ db, changed }: Pick<Context, "db" | "changed">, department: Department, { roles, people }: Approvers): void {
  const before = approversOf(db, department);
  db.prepare("DELETE FROM department_approvers WHERE department = ?").run(department);
  const add = db.prepare("INSERT OR IGNORE INTO department_approvers (department, kind, id) VALUES (?, ?, ?)");
  for (const role of roles) if (role !== "MGT") add.run(department, "role", role);
  for (const id of people) add.run(department, "person", id);
  const after = approversOf(db, department);
  changed({ topic: "approvals", record: "approvers", id: department, version: 1, before, after, central: after });
}

/** This person was chosen by name, and no longer decides for any department. */
export function dropApprover(context: Pick<Context, "db" | "changed">, personId: string): void {
  const departments = context.db.prepare("SELECT department FROM department_approvers WHERE kind = 'person' AND id = ?").pluck().all(personId) as Department[];
  for (const department of departments) {
    const { roles, people } = approversOf(context.db, department);
    saveApprovers(context, department, { roles, people: people.filter((id) => id !== personId) });
  }
}
