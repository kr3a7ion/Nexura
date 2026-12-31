import assert from "node:assert/strict";
import { inspect } from "node:util";
import { test } from "vitest";
import { z } from "zod";
import { commands } from "../commands.ts";
import { reveal, secret } from "../secret.ts";

test("every command has its own name, made of a department and an action", () => {
  const names = commands.map((command) => command.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^[a-z][A-Za-z]*\.[a-z][A-Za-z]*$/);
});

const Login = z.object({ user: z.string(), codes: z.array(secret(z.string().min(4))) });

test("a secret does not show itself wherever it is written down", () => {
  const login = Login.parse({ user: "ada", codes: ["open sesame"] });
  for (const text of [JSON.stringify(login), inspect(login), `${login.codes[0]}`, JSON.stringify({ ...login.codes[0] })]) {
    assert.doesNotMatch(text, /sesame/);
  }
  assert.equal(login.codes[0]!.reveal(), "open sesame");
});

test("a secret is checked like any other text, and revealed only on purpose", () => {
  assert.ok(!Login.safeParse({ user: "ada", codes: ["abc"] }).success);
  const login = Login.parse({ user: "ada", codes: ["open sesame"] });
  assert.deepEqual(reveal(login), { user: "ada", codes: ["open sesame"] });
  assert.equal(reveal(null), null);
});
