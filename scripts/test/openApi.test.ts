import assert from "node:assert/strict";
import { command } from "@hms/contract/command";
import { commands } from "@hms/contract/commands";
import { reads } from "@hms/contract/reads";
import { secret } from "@hms/contract/secret";
import { test } from "vitest";
import { z } from "zod";
import { openApiDocument } from "../openApi.ts";

test("every command is in the document, with its input, answer and refusals", () => {
  const document = openApiDocument(commands, reads);
  for (const { name } of commands) assert.ok(document.paths[`/v1/commands/${name}`], name);

  const { post } = document.paths["/v1/commands/settings.setHotelName"] as any;
  assert.deepEqual(Object.keys(post.requestBody.content["application/json"].schema.properties), ["version", "name"]);
  assert.match(post.responses[409].description, /CHANGED/);
  assert.match(post.responses[409].description, /SERVER_RESTORED/);
  assert.match(post.responses[413].description, /PAYLOAD_TOO_LARGE/);
  assert.match(post.responses[500].description, /INTERNAL_ERROR/);
  assert.match(post.responses[401].description, /NOT_SIGNED_IN/);
});

test("changing a command changes the document, so the check cannot miss it", () => {
  const make = (input: z.ZodObject) =>
    JSON.stringify(openApiDocument([command({ name: "a.b", screens: [], input, result: z.object({}), refusals: {} })], []));
  assert.notEqual(make(z.object({ a: z.string() })), make(z.object({ a: z.string().optional() })));
});

test("a secret is described as the text it is sent as", () => {
  const input = z.object({ password: secret(z.string().min(8)) });
  const document = openApiDocument([command({ name: "a.b", screens: [], input, result: z.object({}), refusals: {} })], []);
  assert.match(JSON.stringify(document), /"password":\{"type":"string","minLength":8\}/);
});

test("every read is in the document, with what may follow its address", () => {
  const document = openApiDocument(commands, reads);
  const { get } = document.paths["/v1/people/staff"] as any;
  assert.deepEqual(get.parameters.map(({ name }: { name: string }) => name), ["limit", "after"]);
  assert.match(get.responses[403].description, /NOT_ALLOWED/);
  assert.ok(document.paths["/v1/setup/start"]);
});
