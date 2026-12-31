import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";
import { createLog, dailyFile, mask } from "../src/kernel/log.ts";
import { tempDir } from "./tempDir.ts";

test("personal and secret fields are masked at any depth, in any letter case", () => {
  assert.deepEqual(
    mask({
      room: "204",
      password: "x",
      guest: { room: "204" },
      caller: { firstName: "A", phone_number: "080", ids: [{ idNumber: "B1", kind: "driver" }] },
      headers: { Cookie: "hms_session=1", Authorization: "Bearer 1" },
      newPin: "1234",
      pinCode: "1234",
      surname: "B",
      nin: "1",
      bvn: "2",
      otp: "3",
      passportNo: "A1",
      shipping: "kept",
      guestId: "kept",
      beginning: "kept",
    }),
    {
      room: "204",
      password: "[masked]",
      guest: "[masked]",
      caller: { firstName: "[masked]", phone_number: "[masked]", ids: [{ idNumber: "[masked]", kind: "driver" }] },
      headers: { Cookie: "[masked]", Authorization: "[masked]" },
      newPin: "[masked]",
      pinCode: "[masked]",
      surname: "[masked]",
      nin: "[masked]",
      bvn: "[masked]",
      otp: "[masked]",
      passportNo: "[masked]",
      shipping: "kept",
      guestId: "kept",
      beginning: "kept",
    },
  );
});

test("a record that points to itself does not hang the server", () => {
  const loop: Record<string, unknown> = { room: "204" };
  loop.self = loop;
  assert.match(JSON.stringify(mask(loop)), /too deep/);
});

test("fields given to a child log are masked, and to a child of that", () => {
  const dir = tempDir();
  const { log, close } = createLog({ dir, level: "info" });
  log.child({ email: "one@example.com" }).child({ nested: { otp: "987654" }, job: "locks" }).info("a job");
  close();
  const line = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!), "utf8"));
  assert.equal(line.email, "[masked]");
  assert.deepEqual(line.nested, { otp: "[masked]" });
  assert.equal(line.job, "locks");
});

test("lines reach the file masked, and an error keeps its stack but not its other fields", () => {
  const dir = tempDir();
  const { log, close } = createLog({ dir, level: "info" });
  const fault = Object.assign(new Error("broken"), { code: "E1", body: "password=x" });
  log.info({ caller: { email: "guest@example.com" } }, "a guest");
  log.error({ err: fault }, "a fault");
  log.error({ job: { failure: fault } }, "a fault under another name");
  log.error(fault);
  close();

  const [name] = fs.readdirSync(dir);
  const text = fs.readFileSync(path.join(dir, name!), "utf8");
  const lines = text.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].caller.email, "[masked]");
  for (const err of [lines[1].err, lines[2].job.failure, lines[3].err]) {
    assert.equal(err.type, "Error");
    assert.equal(err.message, "broken");
    assert.equal(err.code, "E1");
    assert.match(err.stack, /log\.test/);
  }
  assert.doesNotMatch(text, /password=x/);
});

test("one file a day, and only the newest thirty are kept", () => {
  const dir = tempDir();
  let today = new Date(2026, 0, 1, 23, 59);
  const file = dailyFile(dir, () => today);
  for (let day = 1; day <= 32; day++) {
    today = new Date(2026, 0, day, 12);
    file.write(`day ${day}\n`);
    file.write(`day ${day} again\n`);
  }
  file.close();

  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 30);
  assert.equal(names[0], "server-2026-01-03.log");
  assert.equal(names[29], "server-2026-02-01.log");
  assert.equal(fs.readFileSync(path.join(dir, names[29]!), "utf8"), "day 32\nday 32 again\n");
});

test("a log that cannot be written does not stop the server", () => {
  const dir = path.join(tempDir(), "logs");
  fs.writeFileSync(dir, "a file where the folder should be");
  const file = dailyFile(dir, () => new Date());
  assert.doesNotThrow(() => file.write("line\n"));
});
