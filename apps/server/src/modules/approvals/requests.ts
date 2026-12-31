import type { APPROVAL_DEPARTMENTS, APPROVAL_KINDS, APPROVAL_STATUSES } from "@hms/contract/approvals/approvals";
import type { Role } from "@hms/contract/people/departments";
import type { Kobo } from "@hms/contract/money";
import type { Db } from "../../kernel/db.ts";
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
  department: Department;
  folioId: string;
  amountKobo: Kobo;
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

export const decidesFor = (db: Db, { personId, role }: Approver, department: Department): boolean =>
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
