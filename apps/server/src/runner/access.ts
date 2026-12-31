import type { IncomingMessage } from "node:http";
import type { Audience, Callers } from "@hms/contract/command";
import type { DepartmentId, Level, Role } from "@hms/contract/people/departments";
import { refusal } from "./refusal.ts";

export interface Identity {
  personId: string;
  sessionId: string;
  /** Null in a browser that IT has not registered. */
  deviceId: string | null;
  role: Role;
  level: Level;
  /** The department on their staff record. */
  department: string;
  /** Signed in with a temporary password. Nothing is open until they choose their own. */
  mustChange: boolean;
  /** What this person may open now. */
  departments: readonly DepartmentId[];
  screens: ReadonlySet<string>;
}

/** Finds who sent a request. Asked again for every command and live event, so a change works at once. */
export interface Access {
  identify(request: IncomingMessage): Identity | null;
  /** The registered device a request comes from, also when nobody is signed in on it. */
  deviceOf(request: IncomingMessage): string | null;
}

/** Something with no audience is for nobody. */
export function mayOpen(identity: Identity, audience: Audience | undefined): boolean {
  return audience === "everyone" || (audience?.some((screen) => identity.screens.has(screen)) ?? false);
}

/** Refuses whoever may not do this. The answer is null only for what needs no sign-in. */
export function admit(identify: () => Identity | null, callers: Callers): Identity | null {
  if (callers === "public") return null;
  const person = identify();
  if (!person) throw refusal("NOT_SIGNED_IN", "Sign in first.");
  if (callers === "self") return person;
  if (person.mustChange) throw refusal("MUST_CHANGE_PASSWORD", "Choose your own password first.");
  if (!mayOpen(person, callers)) throw refusal("NOT_ALLOWED", "Your account can't do this.");
  return person;
}
