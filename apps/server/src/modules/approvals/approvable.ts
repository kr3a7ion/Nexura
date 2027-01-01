// Commands that may need a second person's yes. Whoever asks keeps working, and the change is made when someone approves.
import type { APPROVAL_KINDS, Asked } from "@hms/contract/approvals/approvals";
import type { Command, Refusals } from "@hms/contract/command";
import type { Kobo } from "@hms/contract/money";
import type { z } from "zod";
import { immediateTransaction } from "../../kernel/tx.ts";
import { handle, type Context, type Handler } from "../../runner/handler.ts";
import { openRequest } from "./requests.ts";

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
    const department = context.person.role === "FIN" ? "finance" : "front-office";
    const id = openRequest(context, { ...question, kind: rule.kind, command: command.name, input: input as object, department, reason: (input as { reason: string }).reason });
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
