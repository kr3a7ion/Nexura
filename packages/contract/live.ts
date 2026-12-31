import { z } from "zod";
import type { Audience } from "./command.ts";

/** The lists a change can belong to, and who hears of it. */
export const TOPICS: Readonly<Record<string, Audience>> = {
  hotel: "everyone",
};

/**
 * GET /v1/live is a stream of server-sent events. Each has an id, "<epoch>:<seq>". A screen
 * that lost the stream sends the last id in the Last-Event-ID header, as browsers do.
 *
 * - "reload": load everything again. Also the first message to a new screen.
 * - "change": LiveChange below. Read the record to see its content.
 * - "heartbeat": every 15 seconds. After 35 seconds without one, the server is out of reach.
 */
export const LiveChange = z.object({
  epoch: z.string(),
  seq: z.int(),
  topic: z.string(),
  record: z.string(),
  id: z.string(),
  version: z.int(),
  /** Milliseconds since 1970. */
  at: z.int(),
});
export type LiveChange = z.infer<typeof LiveChange>;
