import type { Audience, Command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { TOPICS } from "@hms/contract/live";
import { tidy } from "./jobs/tidy.ts";
import type { JobHandlers } from "./jobs/worker.ts";
import { setHotelName } from "./modules/settings/commands/setHotelName.ts";
import { nobodySignedIn, type Access } from "./runner/access.ts";
import type { Handler } from "./runner/handler.ts";

/** What the server is made of. Tests can start it with other parts; no setting can. */
export interface Parts {
  access: Access;
  declared: readonly Command[];
  handlers: readonly Handler[];
  topics: Readonly<Record<string, Audience>>;
  jobs: JobHandlers;
  heartbeatMs: number;
}

export const shipped: Parts = {
  access: nobodySignedIn,
  declared: commands,
  handlers: [setHotelName],
  topics: TOPICS,
  jobs: { tidy },
  heartbeatMs: 15_000,
};
