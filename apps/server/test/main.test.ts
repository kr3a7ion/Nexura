// Starts the real program, as a hotel's computer would.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { HealthResponse } from "@hms/contract/health";
import { onTestFinished, test } from "vitest";
import { openDatabase } from "../src/kernel/db.ts";
import { tempDir } from "./tempDir.ts";

const MAIN = path.join(import.meta.dirname, "..", "src", "main.ts");

function start(env: Record<string, string>) {
  // Started from another folder, because a Windows service does not start in the program's own.
  const child = spawn(process.execPath, [MAIN], {
    cwd: tempDir(),
    env: { ...process.env, HMS_PORT: "0", ...env },
  });
  onTestFinished(() => { child.kill("SIGKILL"); });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return { child, output: () => output };
}

/** Waits for the line that gives the port, and returns the server's address. */
async function address({ child, output }: ReturnType<typeof start>): Promise<string> {
  for (;;) {
    const port = /"port":(\d+)/.exec(output())?.[1];
    if (port) return `http://127.0.0.1:${port}`;
    assert.equal(child.exitCode, null, output());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function stop(child: ChildProcess, signal: NodeJS.Signals): Promise<number | null> {
  const closed = once(child, "close");
  child.kill(signal);
  const [code] = await closed;
  return code;
}

test("starts from an empty folder, survives being killed, and starts again", async () => {
  const dataDir = path.join(tempDir(), "not", "made", "yet");
  for (const run of ["first", "after a kill"]) {
    const server = start({ HMS_DATA_DIR: dataDir });
    const res = await fetch(`${await address(server)}/v1/health`);
    assert.equal(res.status, 200, run);
    assert.equal(HealthResponse.parse(await res.json()).ok, true, run);
    const url = await address(server);
    const command = await fetch(`${url}/v1/commands/settings.setHotelName`, { method: "POST", headers: { origin: url } });
    assert.equal(command.status, 401, "nobody is signed in");
    await stop(server.child, "SIGKILL");
  }
  assert.ok(fs.existsSync(path.join(dataDir, "hotel.db")));
  assert.equal(fs.readdirSync(path.join(dataDir, "logs")).length, 1);
});

// Windows has no signals between programs: kill() always ends the process at once.
test.skipIf(process.platform === "win32")("stops cleanly when asked", async () => {
  const dataDir = tempDir();
  const server = start({ HMS_DATA_DIR: dataDir });
  await fetch(`${await address(server)}/v1/health`);
  assert.equal(await stop(server.child, "SIGTERM"), 0, server.output());
  assert.match(server.output(), /"msg":"stopped"/);
  assert.ok(!fs.existsSync(path.join(dataDir, "hotel.db-wal")), "the database was closed");
});

test("refuses to start on a database newer than the program", async () => {
  const dataDir = tempDir();
  const first = start({ HMS_DATA_DIR: dataDir });
  await address(first);
  await stop(first.child, "SIGKILL");

  const db = openDatabase(path.join(dataDir, "hotel.db"));
  db.exec("INSERT INTO schema_migrations VALUES (9999, 'from_the_future', 0, 'x', 0)");
  db.close();

  const second = start({ HMS_DATA_DIR: dataDir });
  const [code] = await once(second.child, "close");
  assert.equal(code, 1);
  const [logFile] = fs.readdirSync(path.join(dataDir, "logs"));
  const log = fs.readFileSync(path.join(dataDir, "logs", logFile!), "utf8");
  assert.match(log, /"level":"fatal".*newer than this program/, "the reason is in the log file too");
});

test("says which setting is missing", async () => {
  const server = start({ HMS_DATA_DIR: "" });
  const [code] = await once(server.child, "close");
  assert.equal(code, 1);
  assert.match(server.output(), /HMS_DATA_DIR/);
});

test("stops with a reason when the port is taken", async () => {
  const other = net.createServer().listen(0, "127.0.0.1");
  await once(other, "listening");
  onTestFinished(() => { other.close(); });
  const server = start({ HMS_DATA_DIR: tempDir(), HMS_PORT: String((other.address() as AddressInfo).port) });
  const [code] = await once(server.child, "close");
  assert.equal(code, 1);
  assert.match(server.output(), /EADDRINUSE/);
});
