// Commands that may need a second person's yes. Whoever asks keeps working, and the change is made when someone approves.
import crypto from "node:crypto";
import type { APPROVAL_KINDS, Asked } from "@hms/contract/approvals/approvals";
import type { Command, Refusals } from "@hms/contract/command";
import type { Kobo } from "@hms/contract/money";
import type { z } from "zod";
import { nextNumber } from "../../kernel/numbers.ts";
import { immediateTransaction } from "../../kernel/tx.ts";
import { handle, type Context, type Handler } from "../../runner/handler.ts";
import { closeRequest, reportRequest } from "./requests.ts";

/** What a change may use. It runs again when it is approved, and then `person` is still whoever asked. */
export type Doing<R extends Refusals = Refusals> = Pick<Context<R>, "db" | "now" | "changed" | "refuse"> & { person: { personId: string } };

export interface Question {
  mustAsk: boolean;
  folioId: string;
  /** What it is about, such as the bill. The same command about the same thing waits once. */
  subject: string;
  amountKobo: Kobo;
  /** What the approver reads. */
  detail: string;
}

interface Rule<Input, R extends Refusals> {
  kind: (typeof APPROVAL_KINDS)[number];
  /** Refuses whoever may not ask at all, and says whether it needs a yes. */
  look(input: Input, context: Context<R>): Question;
  /** Makes the change, and refuses what can't be done now. It must not trust anything that `look` saw. */
  carryOut(input: Input, context: Doing<R>, approvalId: string | null): void;
}

export interface Approvable extends Handler {
  carryOut: Rule<unknown, Refusals>["carryOut"];
}

const UNDO = new Error("Only tried.");

/** Makes the change and undoes it, so nobody is asked to approve what can't be done. */
function tryOut(context: Doing, work: (context: Doing) => void): void {
  try {
    immediateTransaction(context.db, () => {
      work({ ...context, changed: () => {} });
      throw UNDO;
    });
  } catch (err) {
    if (err !== UNDO) throw err;
  }
}

export function approvable<Input extends z.ZodType, R extends Refusals>(command: Command<Input, typeof Asked, R>, rule: Rule<z.output<Input>, R>): Approvable {
  function ask(input: z.output<Input>, context: Context<R>, { mustAsk: _, ...question }: Question): string {
    const { db, now, person } = context;
    const earlier = db.prepare("SELECT id FROM approvals WHERE command = ? AND subject = ? AND status = 'waiting'").pluck().get(command.name, question.subject) as string | undefined;
    // Never changed in place: an approver would say yes to an amount they did not see.
    if (earlier) closeRequest(context, earlier, "replaced");
    const id = crypto.randomUUIDv7();
    db.prepare(`
      INSERT INTO approvals (id, number, kind, command, input, subject, department, folio_id, amount_kobo, detail, reason, asked_at, asked_by)
      VALUES (@id, @number, @kind, @command, @input, @subject, @department, @folioId, @amountKobo, @detail, @reason, @now, @by)`).run({
        ...question, id, number: `APR-${String(nextNumber(db, "approval")).padStart(3, "0")}`, kind: rule.kind, command: command.name,
        input: JSON.stringify(input), reason: (input as { reason: string }).reason, department: person.role === "FIN" ? "finance" : "front-office", now, by: person.personId,
      });
    reportRequest(context, id, null);
    tryOut(context as unknown as Doing, (trying) => rule.carryOut(input, trying as Doing<R>, id));
    return id;
  }
  const { run } = handle(command, (input, context) => {
    const question = rule.look(input, context);
    if (question.mustAsk) return { approvalId: ask(input, context, question) };
    rule.carryOut(input, context, null);
    return { approvalId: null };
  });
  return { command, run, carryOut: rule.carryOut as Approvable["carryOut"] };
}
