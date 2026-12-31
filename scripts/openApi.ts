// Writes docs/server/openapi.json, the description of the API that the Android app is built
// from. With --check it writes nothing, and fails when the file is out of date.
import fs from "node:fs";
import path from "node:path";
import { COMMON_REFUSALS, EPOCH_HEADER, KEY_HEADER, type Command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { ErrorResponse } from "@hms/contract/errors";
import { HealthResponse } from "@hms/contract/health";
import { LiveChange } from "@hms/contract/live";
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

function commandPath({ name, screens, input, result, refusals }: Command) {
  const codes: Record<string, string[]> = {};
  for (const [code, status] of Object.entries({ ...COMMON_REFUSALS, ...FAULTS, ...refusals })) (codes[status] ??= []).push(code);
  return {
    post: {
      operationId: name,
      description: screens === "everyone" ? "For everyone signed in." : `For whoever can open: ${screens.join(", ")}.`,
      parameters: [
        header(KEY_HEADER, "A new random value for each press. The same value again gives the first answer."),
        header(EPOCH_HEADER, "The part before the colon in the id of the last live event."),
      ],
      requestBody: { required: true, ...json(input) },
      responses: {
        200: { description: "Done and saved.", ...json(result) },
        ...Object.fromEntries(Object.entries(codes).map(([status, list]) => [status, { description: list.join(", "), ...error }])),
      },
    },
  };
}

export function openApiDocument(declared: readonly Command[]) {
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
    "/v1/live": {
      get: {
        operationId: "live",
        description: 'Server-sent events: "reload", "heartbeat", and "change", whose data has the shape below.',
        parameters: [{ ...header("last-event-id", "The id of the last event received."), required: false }],
        responses: {
          200: { description: "The stream.", content: { "text/event-stream": { schema: schemaOf(LiveChange) } } },
          401: { description: "NOT_SIGNED_IN", ...error },
        },
      },
    },
  };
  for (const command of declared) paths[`/v1/commands/${command.name}`] = commandPath(command);
  return {
    openapi: "3.1.0",
    info: { title: "Hotel server", version: "1" },
    paths,
    components: { schemas: { Error: schemaOf(ErrorResponse) } },
  };
}

if (import.meta.main) {
  const file = path.join(import.meta.dirname, "..", "docs", "server", "openapi.json");
  const text = `${JSON.stringify(openApiDocument(commands), null, 2)}\n`;
  if (!process.argv.includes("--check")) {
    fs.writeFileSync(file, text);
  } else if (!fs.existsSync(file) || fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") !== text) {
    console.error("docs/server/openapi.json is out of date. Run: pnpm openapi");
    process.exitCode = 1;
  } else {
    console.log("The API document is up to date.");
  }
}
