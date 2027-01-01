// Writes docs/server/openapi.json, the description of the API that the Android app is built
// from. With --check it writes nothing, and fails when the file is out of date.
import fs from "node:fs";
import path from "node:path";
import { COMMON_REFUSALS, EPOCH_HEADER, KEY_HEADER, type Callers, type Command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { ErrorResponse } from "@hms/contract/errors";
import { HealthResponse } from "@hms/contract/health";
import { LiveChange } from "@hms/contract/live";
import { pathOf, type Read } from "@hms/contract/read";
import { reads } from "@hms/contract/reads";
import { z } from "zod";

/** The shape as it is sent: a secret is plain text on the way. */
function schemaOf(shape: z.ZodType) {
  const { $schema: _, ...schema } = z.toJSONSchema(shape, { io: "input" });
  return schema;
}

const json = (shape: z.ZodType) => ({ content: { "application/json": { schema: schemaOf(shape) } } });
const error = { content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
const header = (name: string, description: string) =>
  ({ name, in: "header", required: true, description, schema: { type: "string" } });

/** Answered by the server around the commands, whatever the command. */
const FAULTS = { PAYLOAD_TOO_LARGE: 413, INTERNAL_ERROR: 500 };

function whoMay(callers: Callers): string {
  if (callers === "public") return "Needs no sign-in.";
  if (callers === "tablet") return "For a tablet that is paired with a desk.";
  if (callers === "server computer") return "Needs no sign-in, but only works in a browser on the server computer itself.";
  if (callers === "self") return "For anyone signed in, also with a temporary password.";
  if (callers === "everyone") return "For everyone signed in.";
  return `For whoever can open: ${callers.join(", ")}.`;
}

/** Refusals the server gives to a GET request, before it looks at who asks. */
const { HTTPS_REQUIRED, WRONG_ORIGIN, INVALID_INPUT } = COMMON_REFUSALS;

/** The answers with an error, listed under their status. */
function errorsOf(refusals: Record<string, number>) {
  const codes: Record<string, string[]> = {};
  for (const [code, status] of Object.entries(refusals)) (codes[status] ??= []).push(code);
  return Object.fromEntries(Object.entries(codes).map(([status, list]) => [status, { description: list.join(", "), ...error }]));
}

function readPath({ name, screens, query, result }: Read) {
  const { properties = {} } = schemaOf(query);
  const { NOT_SIGNED_IN, MUST_CHANGE_PASSWORD, NOT_ALLOWED, NOT_PAIRED, ONLY_AT_SERVER } = COMMON_REFUSALS;
  const access: Record<string, number> = screens === "public" ? {}
    : screens === "server computer" ? { ONLY_AT_SERVER, NOT_ALLOWED }
    : screens === "tablet" ? { NOT_PAIRED }
    : { NOT_SIGNED_IN, ...(screens !== "self" && { MUST_CHANGE_PASSWORD, NOT_ALLOWED }) };
  return {
    get: {
      operationId: name,
      description: whoMay(screens),
      parameters: Object.entries(properties).map(([field, schema]) => ({ name: field, in: "query", required: false, schema })),
      responses: {
        200: { description: "What was asked for.", ...json(result) },
        ...errorsOf({ HTTPS_REQUIRED, WRONG_ORIGIN, INVALID_INPUT, INTERNAL_ERROR: 500, ...access }),
      },
    },
  };
}

/** These are only for the commands they belong to. */
const { CLOCK_IN_DOUBT, NOT_PAIRED, ONLY_AT_SERVER, ...ANY_COMMAND } = COMMON_REFUSALS;

function commandPath({ name, screens, needsToday, input, result, refusals }: Command) {
  return {
    post: {
      operationId: name,
      description: whoMay(screens),
      parameters: [
        header(KEY_HEADER, "A new random value for each press. The same value again gives the first answer."),
        header(EPOCH_HEADER, "From setup/start, or the part before the colon in the id of the last live event."),
      ],
      requestBody: { required: true, ...json(input) },
      responses: {
        200: { description: "Done and saved.", ...json(result) },
        ...errorsOf({ ...ANY_COMMAND, ...(needsToday && { CLOCK_IN_DOUBT }), ...(screens === "tablet" && { NOT_PAIRED }), ...(screens === "server computer" && { ONLY_AT_SERVER }), ...FAULTS, ...refusals }),
      },
    },
  };
}

function livePath(operationId: string, events: string, unknown: string, forbidden: string) {
  return {
    get: {
      operationId,
      description: `Server-sent events. ${events}, whose data has the shape below.`,
      parameters: [{ ...header("last-event-id", "The id of the last event received."), required: false }],
      responses: {
        200: { description: "The stream.", content: { "text/event-stream": { schema: schemaOf(LiveChange) } } },
        401: { description: unknown, ...error },
        403: { description: forbidden, ...error },
        429: { description: "TOO_MANY_STREAMS", ...error },
      },
    },
  };
}

export function openApiDocument(declared: readonly Command[], readable: readonly Read[]) {
  const paths: Record<string, object> = {
    "/v1/health": {
      get: {
        operationId: "health",
        responses: {
          200: { description: "The server works.", ...json(HealthResponse) },
          503: { description: "The server cannot work.", ...json(HealthResponse) },
        },
      },
    },
    "/v1/live": livePath("live", '"reload", "access", "heartbeat", and "change"', "NOT_SIGNED_IN", "HTTPS_REQUIRED, MUST_CHANGE_PASSWORD"),
    "/v1/live/tablet": livePath("liveTablet", 'For a tablet that is paired with a desk: "reload", "heartbeat", and "change"', "NOT_PAIRED", "HTTPS_REQUIRED"),
  };
  for (const command of declared) paths[`/v1/commands/${command.name}`] = commandPath(command);
  for (const read of readable) paths[pathOf(read)] = readPath(read);
  return {
    openapi: "3.1.0",
    info: { title: "Hotel server", version: "1" },
    paths,
    components: { schemas: { Error: schemaOf(ErrorResponse) } },
  };
}

if (import.meta.main) {
  const file = path.join(import.meta.dirname, "..", "docs", "server", "openapi.json");
  const text = `${JSON.stringify(openApiDocument(commands, reads), null, 2)}\n`;
  if (!process.argv.includes("--check")) {
    fs.writeFileSync(file, text);
  } else if (!fs.existsSync(file) || fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") !== text) {
    console.error("docs/server/openapi.json is out of date. Run: pnpm openapi");
    process.exitCode = 1;
  } else {
    console.log("The API document is up to date.");
  }
}
