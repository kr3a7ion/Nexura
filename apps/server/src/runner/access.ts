import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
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

/** A tablet that shows cards to sign. It is no person, and can do nothing else. */
export interface TabletIdentity {
  tabletId: string;
  /** The desk it is paired with. */
  deskId: string;
}

/** Finds who sent a request. Asked again for every command and live event, so a change works at once. */
export interface Access {
  identify(request: IncomingMessage): Identity | null;
  /** The registered device a request comes from, also when nobody is signed in on it. */
  deviceOf(request: IncomingMessage): string | null;
  /** The paired tablet a request comes from. */
  tabletOf(request: IncomingMessage): TabletIdentity | null;
}

/** Something with no audience is for nobody. */
export function mayOpen(identity: Identity, audience: Audience | undefined): boolean {
  return audience === "everyone" || (audience?.some((screen) => identity.screens.has(screen)) ?? false);
}

/** Nothing on the network can have such an address. A program that passes requests on would, so none may stand before this server. */
export const isThisComputer = ({ remoteAddress = "" }: Pick<Socket, "remoteAddress">) => /^(::ffff:)?127\.|^::1$/.test(remoteAddress);

/** Ways to find out who asks. */
export interface Asker {
  identify: () => Identity | null;
  findTablet: () => TabletIdentity | null;
  isAtServer: () => boolean;
}

/** Who was let in. */
export interface Sender {
  person: Identity | null;
  tablet: TabletIdentity | null;
}

/** Refuses whoever may not do this. The answer has nobody in it only for what needs no sign-in. */
export function admit({ identify, findTablet, isAtServer }: Asker, callers: Callers): Sender {
  if (callers === "public") return { person: null, tablet: null };
  if (callers === "server computer") {
    if (!isAtServer()) throw refusal("ONLY_AT_SERVER", "Do this at the server computer itself.");
    return { person: null, tablet: null };
  }
  if (callers === "tablet") {
    const tablet = findTablet();
    if (!tablet) throw refusal("NOT_PAIRED", "This tablet is not paired with a desk.");
    return { person: null, tablet };
  }
  const person = identify();
  if (!person) throw refusal("NOT_SIGNED_IN", "Sign in first.");
  if (callers === "self") return { person, tablet: null };
  if (person.mustChange) throw refusal("MUST_CHANGE_PASSWORD", "Choose your own password first.");
  if (!mayOpen(person, callers)) throw refusal("NOT_ALLOWED", "Your account can't do this.");
  return { person, tablet: null };
}

export const asker = (access: Access, request: IncomingMessage): Asker => ({
  identify: () => access.identify(request),
  findTablet: () => access.tabletOf(request),
  isAtServer: () => isThisComputer(request.socket),
});
