import type { IncomingMessage } from "node:http";
import type { Audience } from "@hms/contract/command";

export interface Identity {
  personId: string;
  deviceId: string;
  /** The screens this person may open now. */
  screens: ReadonlySet<string>;
}

/** Finds who sent a request. Asked again for every command and live event, so a change works at once. */
export interface Access {
  identify(request: IncomingMessage): Identity | null;
}

/** Until Part 3 brings sign-in, nobody is signed in, so the server refuses every command. */
export const nobodySignedIn: Access = { identify: () => null };

/** Something with no audience is for nobody. */
export function mayOpen(identity: Identity, audience: Audience | undefined): boolean {
  return audience === "everyone" || (audience?.some((screen) => identity.screens.has(screen)) ?? false);
}
