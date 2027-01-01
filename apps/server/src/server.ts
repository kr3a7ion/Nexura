import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { ErrorResponse } from "@hms/contract/errors";
import { Router, type Express } from "express";
import type { Logger } from "pino";
import packageJson from "../package.json" with { type: "json" };
import type { Config } from "./config.ts";
import { createApp } from "./http/app.ts";
import { addCommandRoutes } from "./http/commands.ts";
import { guard } from "./http/guard.ts";
import { createLive } from "./http/live.ts";
import { addReadRoutes } from "./http/reads.ts";
import { watchClock } from "./jobs/watchClock.ts";
import { startWorker, type Worker } from "./jobs/worker.ts";
import { adopt, databaseIn, giveUp, markIn, putInPlace, removeLeftovers } from "./kernel/dataFolder.ts";
import { openDatabase, type Db } from "./kernel/db.ts";
import { openHotelKey } from "./kernel/hotelKey.ts";
import { MIGRATIONS, runMigrations } from "./kernel/migrate.ts";
import { backUp } from "./modules/backups/backUp.ts";
import { createParts, type Parts } from "./parts.ts";
import { findBrokenLine } from "./runner/audit.ts";
import { saveJobs } from "./runner/changes.ts";
import { openEpoch } from "./runner/epoch.ts";
import { matchReaders } from "./runner/reader.ts";
import { matchHandlers } from "./runner/run.ts";

const STOP_WAIT_MS = 5000;
/** A virus scanner or a file window on Windows can hold a file for a moment. */
const TRIES = 20;
const TRY_AGAIN_MS = 250;

export interface RunningServer {
  port: number;
  stop(): Promise<void>;
}

/** One hotel's database, and everything that works with it. */
interface Hotel {
  app: Express;
  /** Starts the jobs. */
  start(): void;
  /** Stops the live stream and the jobs, and waits for them a while. */
  quiet(): Promise<unknown>;
  close(): void;
}

/** Opens the database and starts listening. */
export async function startServer(config: Config, log: Logger, parts: Parts = createParts()): Promise<RunningServer> {
  const { dataDir } = config;
  fs.mkdirSync(dataDir, { recursive: true });
  const origins = new Set(config.addresses);
  /** Null only while a restored hotel takes the place of an empty one. */
  let hotel: Hotel | null = openHotel(config, log, parts, origins, openRestored);

  async function openRestored(): Promise<boolean> {
    const empty = hotel!;
    // Closed at once, so that nobody can still begin a new hotel in the empty database.
    hotel = null;
    void empty.quiet();
    empty.close();
    const isInPlace = await keepTrying(() => {
      adopt(dataDir);
      putInPlace(dataDir);
    }, log);
    if (!isInPlace && !giveUp(dataDir)) endProgram(new Error("The restored hotel is only half in its place. The next start goes on with it."));
    try {
      hotel = openHotel(config, log, parts, origins, openRestored);
      hotel.start();
    } catch (err) {
      endProgram(err);
    }
    return isInPlace;
  }

  /** Requests that have no whole answer yet. An open stream is one too. */
  let unanswered = 0;
  let stopping = false;
  /** Browsers keep a connection open for the next request, and would hold up the end for seconds. */
  const closeWhenAnswered = () => { if (stopping && unanswered === 0) server.closeAllConnections(); };

  const server = http.createServer((req, res) => {
    unanswered++;
    res.once("close", () => {
      unanswered--;
      closeWhenAnswered();
    });
    if (hotel) return hotel.app(req, res);
    const error = { code: "STARTING", message: "The server is opening the hotel. Try again in a moment.", requestId: crypto.randomUUID() };
    res.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error } satisfies ErrorResponse));
  });
  try {
    server.listen(config.port, config.host);
    await once(server, "listening");
  } catch (err) {
    hotel?.close();
    throw err;
  }
  const { port } = server.address() as AddressInfo;
  for (const name of ["127.0.0.1", "localhost"]) origins.add(new URL(`http://${name}:${port}`).origin);
  // Last, so that a second copy of the program, which finds the port taken, runs no jobs and removes nothing.
  removeLeftovers(dataDir);
  hotel.start();

  return {
    port,
    async stop() {
      const from = performance.now();
      const since = () => Math.round(performance.now() - from);
      // Requests under way may finish, but not for ever.
      const closed = once(server, "close").then(since);
      server.close();
      const quiet = hotel?.quiet().then(since);
      stopping = true;
      closeWhenAnswered();
      const patience = setTimeout(() => server.closeAllConnections(), STOP_WAIT_MS);
      const [connectionsMs, jobsMs] = await Promise.all([closed, quiet]);
      clearTimeout(patience);
      const databaseFrom = since();
      // Waits for the disk twice. Windows may end the program here: what was saved is safe, and the next start goes on with it.
      hotel?.close();
      log.info({ connectionsMs, jobsMs, databaseMs: since() - databaseFrom }, "closed the connections, the jobs and the database");
    },
  };
}

async function keepTrying(work: () => void, log: Logger): Promise<boolean> {
  for (let tries = 1; ; tries++) {
    try {
      work();
      return true;
    } catch (err) {
      if (tries === TRIES) {
        log.error({ err }, "the restored hotel could not be put in its place, so the server stays empty");
        return false;
      }
    }
    await wait(TRY_AGAIN_MS);
  }
}

/** For what can't be put right here. The next start tries again. */
function endProgram(err: unknown): never {
  setImmediate(() => { throw err; });
  throw err;
}

function openHotel(config: Config, log: Logger, parts: Parts, origins: ReadonlySet<string>, openRestored: () => Promise<boolean>): Hotel {
  const { dataDir } = config;
  putInPlace(dataDir);
  const db = openDatabase(databaseIn(dataDir));
  try {
    runMigrations(db, { migrationsDir: MIGRATIONS, backupDir: path.join(dataDir, "backups"), log });
    openHotelKey(db, dataDir);
    return buildHotel(db, config, log, parts, origins, openRestored);
  } catch (err) {
    db.close();
    throw err;
  }
}

function buildHotel(db: Db, { dataDir }: Config, log: Logger, parts: Parts, origins: ReadonlySet<string>, openRestored: () => Promise<boolean>): Hotel {
  const { topics, heartbeatMs } = parts;
  const clock = parts.clock(db);
  const jobs = { ...parts.jobs, watchClock: watchClock(clock, log), backUp: backUp(log) };
  const access = parts.access(db, clock.now);
  const handlers = matchHandlers(parts.declared, parts.handlers);
  const readers = matchReaders(parts.reads, parts.readers);
  // A changed audit log is a matter for the owner, and no reason to stop the hotel.
  const brokenLine = findBrokenLine(db);
  if (brokenLine !== null) log.error({ line: brokenLine }, "the audit log was changed from outside");

  const epoch = openEpoch(db, markIn(dataDir), log, clock.now());
  const live = createLive({ db, log, epoch: epoch.id, access, topics, heartbeatMs });
  let worker: Worker | undefined;
  function afterCommit(): void {
    live.wake();
    void worker?.wake();
  }

  const api = Router();
  api.use(guard(origins));
  addCommandRoutes(api, handlers, access, { db, clock, epoch, jobs, afterCommit, openRestored });
  addReadRoutes(api, readers, access, { db, clock, epoch: epoch.id });
  api.get("/v1/live", live.route);
  api.get("/v1/live/tablet", live.tabletRoute);

  return {
    app: createApp({ db, log, version: packageJson.version, api }),
    start() { worker = startWorker({ db, log, jobs, save: saveJobs(db, epoch, live.wake), now: clock.now }); },
    async quiet() {
      live.stop();
      await worker?.stop(STOP_WAIT_MS);
    },
    close() { db.close(); },
  };
}
