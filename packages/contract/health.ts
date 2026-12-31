import { z } from "zod";

/** GET /v1/health answers 200 when ok, and 503 when the server cannot work. */
export const HealthResponse = z.object({
  ok: z.boolean(),
  /** The version of the server program. */
  version: z.string(),
  /** The last database migration, or null when the database cannot be read. */
  schemaVersion: z.number().int().nonnegative().nullable(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;
