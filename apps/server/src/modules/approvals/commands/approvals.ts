import * as contract from "@hms/contract/approvals/approvals";
import { AppError } from "../../../kernel/appError.ts";
import { immediateTransaction } from "../../../kernel/tx.ts";
import { mayOpen } from "../../../runner/access.ts";
import type { Change } from "../../../runner/changes.ts";
import { handle, type Context, type Handler } from "../../../runner/handler.ts";
import { checkInput } from "../../../runner/run.ts";
import { findPerson } from "../../people/public.ts";
import type { Approvable } from "../approvable.ts";
import { closeRequest, decidesFor, findRequest, samePerson, type Request } from "../requests.ts";
import { saveApprovers } from "../approvers.ts";

type Deciding = Context<typeof contract.approve.refusals>;

function getRequest({ db, now, person, refuse }: Deciding, id: string): Request {
  const request = findRequest(db, id);
  if (!request) throw refuse("NO_SUCH_REQUEST", "There is no such request.");
  if (!decidesFor(db, person, request.department)) throw refuse("NOT_YOURS", "This account does not decide on this department's requests.");
  const why = samePerson(db, request, person.personId, now);
  if (why) throw refuse("SAME_PERSON", why);
  if (request.status === "replaced") throw refuse("ALREADY_DECIDED", "This was asked again with something changed. Look at the new request.");
  if (request.status === "withdrawn") throw refuse("ALREADY_DECIDED", "Nobody needs an answer to this any more.");
  if (request.status !== "waiting") throw refuse("ALREADY_DECIDED", "This request has already been decided.");
  return request;
}

/** `approvables` are all commands that can wait for a yes. */
export function approvalHandlers(approvables: readonly Approvable[]): Handler[] {
  const commandOf = (name: string) => {
    const found = approvables.find(({ command }) => command.name === name);
    if (!found) throw new Error(`No approval can carry out ${name}.`);
    return found;
  };

  /** Does what was asked, or says why it can't be done any more, and then has changed nothing. */
  function carryOut({ db, now, changed }: Deciding, { id, command: name, input, askedBy }: Request): string | null {
    const { command, carryOut } = commandOf(name);
    const changes: Change[] = [];
    try {
      immediateTransaction(db, () => carryOut(checkInput(command.input, JSON.parse(input)), {
        db, now, person: { personId: askedBy },
        changed: (change) => { changes.push(change); },
        refuse: (code, message, extra) => new AppError(command.refusals[code]!, code, message, extra),
      }, id));
    } catch (err) {
      if (err instanceof AppError) return err.message;
      throw err;
    }
    changes.forEach(changed);
    return null;
  }

  const approve = handle(contract.approve, ({ approvalId, note: said }, context) => {
    const problem = carryOut(context, getRequest(context, approvalId));
    const [status, note] = problem === null ? ["approved", ""] as const : ["too late", problem] as const;
    closeRequest(context, approvalId, status, context.person.personId, problem ?? said);
    return { status, note };
  });

  const decline = handle(contract.decline, ({ approvalId, note }, context) => {
    getRequest(context, approvalId);
    closeRequest(context, approvalId, "declined", context.person.personId, note);
    return {};
  });

  const askAgain = handle(contract.askAgain, ({ approvalId, reason }, context) => {
    const { db, person, refuse } = context;
    const request = findRequest(db, approvalId);
    if (!request || !mayOpen(person, commandOf(request.command).command.screens as string[])) throw refuse("NO_SUCH_REQUEST", "There is no such request.");
    const { command: name, subject, status, input } = request;
    const isWaiting = db.prepare("SELECT 1 FROM approvals WHERE command = ? AND subject = ? AND status = 'waiting'").get(name, subject);
    if (status !== "declined" || isWaiting) throw refuse("ALREADY_ASKED", "This was not declined, or it has already been asked for again.");
    const { command, run } = commandOf(name);
    const again = checkInput(command.input, { ...JSON.parse(input), reason });
    return run(again, { ...context, refuse: (code, message, extra) => new AppError(command.refusals[code]!, code, message, extra) }, undefined) as { approvalId: string | null };
  });

  const setApprovers = handle(contract.setApprovers, ({ department, roles, people }, context) => {
    const { db, person, refuse } = context;
    if (person.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes who approves.");
    if (people.some((id) => { const found = findPerson(db, id); return !found?.role || found.leftOn; })) throw refuse("NO_SUCH_PERSON", "Choose people who work here and can sign in.");
    saveApprovers(context, department, { roles, people });
    return {};
  });

  return [approve, decline, askAgain, setApprovers];
}
