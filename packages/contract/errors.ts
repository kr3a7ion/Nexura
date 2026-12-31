import { z } from "zod";

/** What every refused or failed request answers with. The HTTP status says what kind of refusal it is. */
export const ErrorResponse = z.object({
  error: z.object({
    /** For programs, such as NO_ROOM_LEFT. */
    code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    /** A plain sentence the screen shows as it is. */
    message: z.string().min(1),
    /** The input field at fault, when there is one. */
    field: z.string().optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    /** Finds the matching line in the server's log. */
    requestId: z.string().min(1),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;
