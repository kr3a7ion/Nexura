import fs from "node:fs";
import path from "node:path";
import { EPOCH_HEADER, KEY_HEADER } from "@hms/contract/command";
import { pino, type Logger } from "pino";
import { onTestFinished } from "vitest";
import type { Db } from "../src/kernel/db.ts";
import type { Parts } from "../src/parts.ts";
import { startServer } from "../src/server.ts";
import { putReadyHotel } from "./readyHotel.ts";
import { openQuickly } from "./smallHotel.ts";
import { testParts } from "./testParts.ts";

export interface TestServer {
  url: string;
  dataDir: string;
  /** A second connection, to look at what was saved. */
  db: Db;
  stop(): Promise<void>;
}

/** Shows only how long each part of a stop took, and only when it was long. Written directly, because vitest hides what a passing test prints. */
const quiet = pino({ level: "info" }, {
  write(line) {
    const { msg, connectionsMs, jobsMs, databaseMs } = JSON.parse(line);
    if (Math.max(connectionsMs, jobsMs, databaseMs) > 2000) fs.writeSync(2, `Slow stop: ${line}`);
  },
});

export async function startTestServer(dataDir: string, parts: Parts = testParts, log: Logger = quiet): Promise<TestServer> {
  putReadyHotel(dataDir);
  const config = { dataDir, host: "127.0.0.1", port: 0, addresses: [], logLevel: "info" };
  const { port, stop } = await startServer(config, log, parts);
  // The last connection to close writes everything into the main file and waits for the disk. In a test that is this one,
  // which does not wait, because a busy test computer can hold up a disk for longer than a test may take to end.
  const db = openQuickly(path.join(dataDir, "hotel.db"));
  let stopped: Promise<void> | undefined;
  const server = {
    url: `http://127.0.0.1:${port}`,
    dataDir,
    db,
    stop: () => {
      stopped ??= stop().finally(() => db.close());
      return stopped;
    },
  };
  onTestFinished(server.stop);
  return server;
}

export const currentEpoch = (db: Db) => db.prepare("SELECT epoch FROM epochs ORDER BY n DESC LIMIT 1").pluck().get() as string;

let keys = 0;

export interface Send {
  person?: "manager" | "cleaner" | "nobody";
  key?: string;
  epoch?: string;
}

/** Sends a command the way a screen does, and returns the status and the answer. */
export async function send(server: TestServer, name: string, input: unknown, options: Send = {}) {
  const { person = "manager", key = `test-key-${++keys}`, epoch = currentEpoch(server.db) } = options;
  const res = await fetch(`${server.url}/v1/commands/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: server.url, "x-test-person": person, [KEY_HEADER]: key, [EPOCH_HEADER]: epoch },
    body: JSON.stringify(input),
  });
  return { status: res.status, body: (await res.json()) as any };
}

export const setName = (server: TestServer, version: number, name: string, options?: Send) =>
  send(server, "settings.setHotelName", { version, name }, options);

export const hotelRow = (db: Db) => db.prepare("SELECT name, version FROM hotel").get() as { name: string; version: number };
export const countRows = (db: Db, table: string) => db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
