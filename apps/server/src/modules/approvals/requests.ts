import crypto from "node:crypto";
import type { APPROVAL_DEPARTMENTS, APPROVAL_KINDS, APPROVAL_STATUSES } from "@hms/contract/approvals/approvals";
import type { Role } from "@hms/contract/people/departments";
import type { Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
import { nextNumber } from "../../kernel/numbers.ts";
import type { Context } from "../../runner/handler.ts";
import { whoCouldBe } from "../people/public.ts";

export type Status = (typeof APPROVAL_STATUSES)[number];
export type Department = (typeof APPROVAL_DEPARTMENTS)[number];

export interface Request {
  id: string;
  number: string;
  kind: (typeof APPROVAL_KINDS)[number];
  command: string;
  input: string;
  subject: string;
  /** Null: only hotel managers decide. */
  department: Department | null;
  /** Both null when it is not about money. */
  folioId: string | null;
  amountKobo: Kobo | null;
  askedBy: string;
  askedAt: number;
  status: Status;
  decidedBy: string | null;
}

export const findRequest = (db: Db, id: string) => db.prepare(`
  SELECT id, number, kind, command, input, subject, department, folio_id AS folioId, amount_kobo AS amountKobo, asked_by AS askedBy, asked_at AS askedAt, status, decided_by AS decidedBy
  FROM approvals WHERE id = ?`).get(id) as Request | undefined;

/** What people typed, and the detail with a guest's own things in it, stay out of the audit log and out of central. */
const recordOf = ({ id: _, input: __, subject: ___, ...request }: Request) => request;

type Reporting = Pick<Context, "db" | "now" | "changed">;

export function reportRequest({ db, changed }: Reporting, id: string, before: Request | null): void {
  const after = recordOf(findRequest(db, id)!);
  changed({ topic: "approvals", record: "approval", id, version: before ? 2 : 1, before: before && recordOf(before), after, central: after });
}

/** Asks for a yes. The same command about the same thing waits once. */
export function openRequest(
  context: Reporting & { person: { personId: string } },
  { input, ...asked }: Pick<Request, "kind" | "command" | "subject" | "department" | "folioId" | "amountKobo"> & { input: object; detail: string; reason: string },
): string {
  const { db, now, person } = context;
  const earlier = db.prepare("SELECT id FROM approvals WHERE command = ? AND subject = ? AND status = 'waiting'").pluck().get(asked.command, asked.subject) as string | undefined;
  // Never changed in place: an approver would say yes to what they did not see.
  if (earlier) closeRequest(context, earlier, "replaced");
  const id = crypto.randomUUIDv7();
  db.prepare(`
    INSERT INTO approvals (id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by)
    VALUES (@id, @number, @kind, @command, @input, @subject, @department, @folioId, @amountKobo, @detail, @reason, @now, @by)`)
    .run({ ...asked, id, number: `APR-${nextNumber(db, "approval").text}`, input: JSON.stringify(input), now, by: person.personId });
  reportRequest(context, id, null);
  return id;
}

export const withdrawRequest = (context: Reporting, id: string): void => closeRequest(context, id, "withdrawn");

/** Ends a request, once. The database refuses a second time. */
export function closeRequest(context: Reporting, id: string, status: Exclude<Status, "waiting">, decidedBy: string | null = null, note = ""): void {
  const before = findRequest(context.db, id)!;
  context.db.prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?, note = ? WHERE id = ?").run(status, context.now, decidedBy, note, id);
  reportRequest(context, id, before);
}

export interface Approver {
  personId: string;
  role: Role;
}

const DAY_MS = 24 * 60 * 60_000;

export const decidesFor = (db: Db, { personId, role }: Approver, department: Department | null): boolean =>
  role === "MGT" || db.prepare(`
    SELECT EXISTS (SELECT 1 FROM department_approvers WHERE department = ? AND ((kind = 'role' AND id = ?) OR (kind = 'person' AND id = ?)))`)
    .pluck().get(department, role, personId) === 1;

/**
 * Why these two may be one person, or null. Whoever could have asked as this person must not be able to approve as that one.
 * Who could have asked counts only for a day after a password was given: for ever would leave a hotel with one manager,
 * who made every account, with nobody to decide.
 */
export function samePerson(db: Db, { askedBy, askedAt }: Pick<Request, "askedBy" | "askedAt">, approver: string, now: number): string | null {
  if (askedBy === approver) return "Someone else must decide on your own request.";
  const approving = whoCouldBe(db, approver, now);
  if (approving.has(askedBy)) return "Whoever asked made this account, or gave it its password. Someone else must decide.";
  const asking = whoCouldBe(db, askedBy, askedAt, now - DAY_MS);
  return [...asking].some((id) => approving.has(id))
    ? "Whoever asked got their account or a password less than a day ago, from you or from someone who made your account or gave it its password. Someone else must decide."
    : null;
}

/** Whether whoever did something then may be this person now. */
export const mayBeSame = (db: Db, didIt: string, at: number, personId: string, now: number): boolean => samePerson(db, { askedBy: didIt, askedAt: at }, personId, now) !== null;
