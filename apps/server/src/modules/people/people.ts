import crypto from "node:crypto";
import { DEPARTMENTS, homeOf, ROLES, type DepartmentId, type Level, type Role } from "@hms/contract/people/departments";
import type { AppError } from "../../kernel/appError.ts";
import type { Db } from "../../kernel/db.ts";
import type { Identity } from "../../runner/access.ts";
import type { Context } from "../../runner/handler.ts";

/** A person as the rules, the screens and the audit log see them. */
export interface Person {
  name: string;
  jobTitle: string;
  department: string;
  level: Level;
  leftOn: string | null;
  leftReason: string | null;
  version: number;
  blockedScreens: string[];
  /** The rest is null for a person with no sign-in. */
  username: string | null;
  role: Role | null;
  mustChange: boolean | null;
  firstSignedInAt: number | null;
}

export const PERSON_COLUMNS = `
  p.name, p.job_title AS jobTitle, p.department, p.level, p.left_on AS leftOn, p.left_reason AS leftReason, p.version,
  (SELECT json_group_array(screen) FROM person_blocks WHERE person_id = p.id) AS blockedScreens,
  u.username, u.role, u.must_change AS mustChange, u.first_signed_in_at AS firstSignedInAt`;

export type PersonRow = Omit<Person, "blockedScreens" | "mustChange"> & { blockedScreens: string; mustChange: 0 | 1 | null };

export const toPerson = ({ blockedScreens, mustChange, ...row }: PersonRow): Person => ({
  ...row,
  blockedScreens: JSON.parse(blockedScreens),
  mustChange: mustChange === null ? null : mustChange === 1,
});

/** False on a new server: it holds no hotel yet. */
export const hasPeople = (db: Db): boolean => db.prepare("SELECT 1 FROM staff").get() !== undefined;

export function findPerson(db: Db, id: string): Person | undefined {
  const row = db.prepare(`SELECT ${PERSON_COLUMNS} FROM staff p LEFT JOIN users u ON u.person_id = p.id WHERE p.id = ?`).get(id);
  return row ? toPerson(row as PersonRow) : undefined;
}

type Changing = Pick<Context, "db" | "now" | "changed">;

function report({ changed }: Changing, id: string, version: number, before: Person | null, after: Person | null): void {
  // Names and posts go to central, usernames do not (section 7.1).
  const { name, jobTitle, department, level, leftOn } = after ?? before!;
  changed({ topic: "staff", record: "person", id, version, before, after, central: { name, jobTitle, department, level, leftOn } });
}

/** Changes something about a person. Everything goes through here, so nothing is left out of the audit log. */
export function changePerson(context: Changing, id: string, write: () => void): void {
  const { db, now } = context;
  const before = findPerson(db, id)!;
  write();
  db.prepare("UPDATE staff SET version = version + 1, updated_at = ? WHERE id = ?").run(now, id);
  const after = findPerson(db, id)!;
  report(context, id, after.version, before, after);
}

export interface NewPerson {
  name: string;
  username: string;
  role: Role;
  passwordHash: string;
  /** The password is a temporary one. False for the owner, who chose it and is signed in at once. */
  mustChange: boolean;
  createdBy: string | null;
}

/** Puts a person on the staff list and gives them a sign-in. */
export function addPerson(context: Changing, { name, username, role, passwordHash, mustChange, createdBy }: NewPerson): string {
  const { db, now } = context;
  const id = crypto.randomUUIDv7();
  const { name: jobTitle, department } = ROLES[role];
  db.prepare(`INSERT INTO staff (id, name, job_title, department, level, created_at, created_by, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, name, jobTitle, department, role === "MGT" ? "Manager" : "Staff", now, createdBy, now);
  db.prepare("INSERT INTO users (person_id, username, password_hash, must_change, role, first_signed_in_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, username, passwordHash, mustChange ? 1 : 0, role, mustChange ? null : now);
  rememberGiver(db, id, createdBy, now, true);
  report(context, id, 1, null, findPerson(db, id)!);
  return id;
}

export function removePerson(context: Changing, id: string): void {
  const person = findPerson(context.db, id)!;
  context.db.prepare("DELETE FROM staff WHERE id = ?").run(id);
  report(context, id, person.version + 1, person, null);
}

export function setPassword(db: Db, id: string, passwordHash: string, mustChange: boolean): void {
  db.prepare("UPDATE users SET password_hash = ?, must_change = ? WHERE person_id = ?").run(passwordHash, mustChange ? 1 : 0, id);
}

/** Remembers who handed this person a password, or with null that nobody else can have it. */
export function rememberGiver(db: Db, id: string, givenBy: string | null, at: number, isNew = false): void {
  db.prepare("INSERT INTO password_givers (person_id, given_by, at, is_new) VALUES (?, ?, ?, ?)").run(id, givenBy, at, isNew ? 1 : 0);
}

/**
 * Everyone who could be signed in as this person at that moment, themselves first of all: who made the account or gave its
 * last password, and who could be signed in as those when they did it. Only the owner's reset code, or a password from
 * somebody else, ends the second. With `since`, only through what happened after it.
 */
export function whoCouldBe(db: Db, personId: string, at: number, since = 0): Set<string> {
  return new Set(db.prepare(`
    WITH RECURSIVE who (id, before) AS (
      SELECT @personId, (SELECT coalesce(max(n), 0) + 1 FROM password_givers WHERE at <= @at)
      UNION
      SELECT g.given_by, g.n FROM who w JOIN password_givers g ON g.person_id = w.id AND g.n < w.before
      WHERE g.given_by IS NOT NULL AND g.at > @since
        AND (g.is_new = 1 OR g.n = (SELECT max(n) FROM password_givers WHERE person_id = w.id AND n < w.before)))
    SELECT id FROM who`).pluck().all({ personId, at, since }) as string[]);
}

/** Whoever has a reset code is the owner. */
export function saveResetCode(db: Db, personId: string, codeHash: string, now: number): void {
  db.prepare("INSERT OR REPLACE INTO owner_reset_codes (person_id, code_hash, made_at) VALUES (?, ?, ?)").run(personId, codeHash, now);
}

/** Says which department must be switched on before anyone has this role, or null. */
export function departmentOff(db: Db, role: Role): string | null {
  const home: DepartmentId | undefined = homeOf(role);
  const isOff = home && db.prepare("SELECT 1 FROM departments WHERE id = ? AND is_on = 0").get(home);
  return isOff ? DEPARTMENTS[home].name : null;
}

interface Asking {
  db: Db;
  person: Identity;
  refuse(code: "NOT_YOURS" | "NO_SUCH_PERSON", message: string): AppError;
}

/** The person a command is about, if they still work here. */
export function getPerson({ db, refuse }: Asking, id: string): Person {
  const person = findPerson(db, id);
  if (!person || person.leftOn) throw refuse("NO_SUCH_PERSON", "That person is not on the staff list.");
  return person;
}

/** The same, for a command about their sign-in. */
export function getAccount(asking: Asking, id: string): Person & { username: string; role: Role } {
  const { username, role, ...person } = getPerson(asking, id);
  if (!username || !role) throw asking.refuse("NO_SUCH_PERSON", "That person has no sign-in.");
  return { ...person, username, role };
}

/** Roles that can open accounts themselves, so only a manager gives them, takes them, or resets their passwords. */
export const isManagers = (role: Role) => role === "MGT" || role === "IT" || role === "HR";

/**
 * HR and hotel managers may change anyone's level and blocks. A department's manager may change those of staff
 * and supervisors in their own department. Nobody may change their own.
 */
export function mustManage(asking: Asking, id: string, target: Person): void {
  const { person: by, refuse } = asking;
  if (by.personId === id) throw refuse("NOT_YOURS", "Nobody changes their own level, title or access.");
  if (by.role === "MGT" || by.role === "HR") return;
  if (by.level !== "Manager" || by.department !== target.department) {
    throw refuse("NOT_YOURS", "Only HR or this department's manager can change this.");
  }
  if (target.level === "Manager") throw refuse("NOT_YOURS", "Only HR changes a manager.");
}
