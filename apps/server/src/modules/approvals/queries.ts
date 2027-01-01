import * as contract from "@hms/contract/approvals/approvals";
import type { z } from "zod";
import { answer } from "../../runner/reader.ts";
import { approversOf } from "./approvers.ts";
import { decidesFor, samePerson } from "./requests.ts";

type Shown = z.output<typeof contract.waiting.result>["items"][number];

const SHOWN = `
  SELECT p.id, p.number, p.kind, p.status, p.department, p.folio_id AS folioId, f.number AS folioNumber, coalesce(a.name, r.name, g.name) AS payerName,
         p.amount_kobo AS amountKobo, p.detail, p.reason, s.name AS askedBy, s.left_on AS askerLeftOn, p.asked_at AS askedAt, d.name AS decidedBy, p.decided_at AS decidedAt, p.note,
         p.asked_by AS askedById
  FROM approvals p LEFT JOIN folios f ON f.id = p.folio_id JOIN staff s ON s.id = p.asked_by LEFT JOIN staff d ON d.id = p.decided_by
    LEFT JOIN accounts a ON a.id = f.account_id LEFT JOIN groups r ON r.id = f.group_id LEFT JOIN bookings b ON b.id = f.booking_id LEFT JOIN guests g ON g.id = b.guest_id`;

const waiting = answer(contract.waiting, (_query, { db, now, person }) => {
  const rows = db.prepare(`${SHOWN} WHERE p.status = 'waiting' ORDER BY p.rowid`).all() as (Shown & { askedById: string })[];
  return {
    items: rows.filter(({ department, askedById, askedAt }) => decidesFor(db, person, department) && samePerson(db, { askedBy: askedById, askedAt }, person.personId, now) === null),
  };
});

const forBill = answer(contract.forBill, ({ folioId }, { db }) => ({ items: db.prepare(`${SHOWN} WHERE p.folio_id = ? ORDER BY p.rowid DESC`).all(folioId) as Shown[] }));

const approvers = answer(contract.approvers, (_query, { db }) => {
  const named = db.prepare("SELECT s.id, s.name FROM department_approvers a JOIN staff s ON s.id = a.id WHERE a.department = ? AND a.kind = 'person' ORDER BY s.name");
  return {
    items: contract.APPROVAL_DEPARTMENTS.map((department) => (
      { department, roles: approversOf(db, department).roles, people: named.all(department) as { id: string; name: string }[] })),
  };
});

export const approvalReaders = [waiting, forBill, approvers];
