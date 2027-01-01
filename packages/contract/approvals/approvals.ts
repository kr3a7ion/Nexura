// Decisions that need a second person: about money, and going into a room that is not to be disturbed. Checking in and out
// never waits for one.
import { z } from "zod";
import { command } from "../command.ts";
import { BILL_SCREENS } from "../finance/bills.ts";
import type { DepartmentId } from "../people/departments.ts";
import { PersonId, RoleCode } from "../people/fields.ts";
import { Id } from "../property/fields.ts";
import { NOTHING, read } from "../read.ts";

export const APPROVAL_KINDS = ["rate", "discount", "void", "refund", "write-off", "tax withheld", "room entry"] as const;
/** "too late": someone said yes, but it could no longer be done. "replaced": the same was asked again before anyone decided.
 * "withdrawn": it is not needed any more. */
export const APPROVAL_STATUSES = ["waiting", "approved", "declined", "too late", "replaced", "withdrawn"] as const;

/** Whose requests somebody decides on. */
export const APPROVAL_DEPARTMENTS = [
  "front-office", "access-security", "maintenance", "restaurant-pos", "finance", "inventory",
] as const satisfies readonly DepartmentId[];

/** What a command answers that may need a yes. Null: it was done at once. */
export const Asked = z.object({ approvalId: z.string().nullable() });

const Decided = z.object({
  status: z.enum(["approved", "too late"]),
  /** Why it could not be done any more, or empty. */
  note: z.string(),
});

const DECIDING_REFUSALS = {
  NO_SUCH_REQUEST: 404,
  /** Also when it was replaced: the new request may ask for more. */
  ALREADY_DECIDED: 409,
  /** They do not approve for this department. */
  NOT_YOURS: 403,
  /** They asked for it, or one person could have both accounts. */
  SAME_PERSON: 403,
} as const;

/** Says yes, and carries out exactly what was asked. If that can't be done any more, the request is kept as "too late". */
export const approve = command({
  name: "approvals.approve",
  screens: "everyone",
  input: z.strictObject({ approvalId: Id, /** For whoever asked. */ note: z.string().trim().max(200).default("") }),
  result: Decided,
  refusals: DECIDING_REFUSALS,
});

export const decline = command({
  name: "approvals.decline",
  screens: "everyone",
  input: z.strictObject({ approvalId: Id, note: z.string().trim().min(3, "Say why.").max(200) }),
  result: z.object({}),
  refusals: DECIDING_REFUSALS,
});

/** Sends a declined request again. Everything is checked as if it were new, and whoever sends it is the one who asks. */
export const askAgain = command({
  name: "approvals.askAgain",
  screens: "everyone",
  input: z.strictObject({ approvalId: Id, reason: z.string().trim().min(3, "Say what changed since it was declined.").max(200) }),
  result: Asked,
  refusals: { NO_SUCH_REQUEST: 404, /** It was not declined, or it waits again already. */ ALREADY_ASKED: 409 },
});

const Department = z.enum(APPROVAL_DEPARTMENTS);

/** Who decides for a department, besides hotel managers, who always can. */
export const setApprovers = command({
  name: "approvals.setApprovers",
  screens: ["settings-approvers"],
  input: z.strictObject({ department: Department, roles: z.array(RoleCode).max(20), people: z.array(PersonId).max(100) }),
  result: z.object({}),
  /** `NOT_YOURS`: only a hotel manager, so that IT can't give itself more. */
  refusals: { NOT_YOURS: 403, NO_SUCH_PERSON: 404 },
});

export const approvers = read({
  name: "approvals.approvers",
  screens: ["settings-approvers"],
  query: NOTHING,
  result: z.object({
    items: z.array(z.object({ department: Department, roles: z.array(RoleCode), people: z.array(z.object({ id: z.string(), name: z.string() })) })),
  }),
});

const Approval = z.object({
  id: z.string(), number: z.string(),
  kind: z.enum(APPROVAL_KINDS), status: z.enum(APPROVAL_STATUSES),
  /** Null: only hotel managers decide. This and the next four are null for a room entry. */
  department: Department.nullable(),
  folioId: z.string().nullable(), folioNumber: z.string().nullable(), payerName: z.string().nullable(),
  /** With VAT. Of a rate: what all nights would come to. */
  amountKobo: z.int().nullable(),
  /** What would happen, in words, and why. */
  detail: z.string(), reason: z.string(),
  askedBy: z.string(), askedAt: z.int(),
  /** Their last day, if they have left. Their request can still be decided, because the guest may be owed the money. */
  askerLeftOn: z.string().nullable(),
  decidedBy: z.string().nullable(), decidedAt: z.int().nullable(), note: z.string(),
});

/** Everything that waits for the person who asks, the oldest first. Not their own requests. */
export const waiting = read({ name: "approvals.waiting", screens: "everyone", query: NOTHING, result: z.object({ items: z.array(Approval) }) });

/** Every request about a bill, the newest first, so whoever asked sees the answer. */
export const forBill = read({
  name: "approvals.forBill", screens: BILL_SCREENS, query: z.object({ folioId: Id }), result: z.object({ items: z.array(Approval) }),
});
