import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Router } from "express";
import type { Logger } from "pino";
import packageJson from "../package.json" with { type: "json" };
import type { Config } from "./config.ts";
import { createApp } from "./http/app.ts";
import { addCommandRoutes } from "./http/commands.ts";
import { guard } from "./http/guard.ts";
import { createLive } from "./http/live.ts";
import { addReadRoutes } from "./http/reads.ts";
import { watchClock } from "./jobs/watchClock.ts";
import { startWorker } from "./jobs/worker.ts";
import { openDatabase, type Db } from "./kernel/db.ts";
import { openHotelKey } from "./kernel/hotelKey.ts";
import { runMigrations } from "./kernel/migrate.ts";
import { createParts, type Parts } from "./parts.ts";
import { findBrokenLine } from "./runner/audit.ts";
import { saveJobs } from "./runner/changes.ts";
import { openEpoch } from "./runner/epoch.ts";
import { matchReaders } from "./runner/reader.ts";
import { matchHandlers } from "./runner/run.ts";

const STOP_WAIT_MS = 5000;

export interface RunningServer {
  port: number;
  stop(): Promise<void>;
}

/** Opens the database and starts listening. */
export async function startServer(config: Config, log: Logger, parts: Parts = createParts()): Promise<RunningServer> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase(path.join(config.dataDir, "hotel.db"));
  try {
    runMigrations(db, {
      migrationsDir: path.join(import.meta.dirname, "migrations"),
      backupDir: path.join(config.dataDir, "backups"),
      log,
    });
    openHotelKey(db, config.dataDir);
    return await listen(db, config, log, parts);
  } catch (err) {
    db.close();
    throw err;
  }
}

async function listen(db: Db, config: Config, log: Logger, parts: Parts): Promise<RunningServer> {
  const { topics, heartbeatMs } = parts;
  const clock = parts.clock(db);
  const jobs = { ...parts.jobs, watchClock: watchClock(clock, log) };
  const access = parts.access(db, clock.now);
  const handlers = matchHandlers(parts.declared, parts.handlers);
  const readers = matchReaders(parts.reads, parts.readers);
  // A changed audit log is a matter for the owner, and no reason to stop the hotel.
  const brokenLine = findBrokenLine(db);
  if (brokenLine !== null) log.error({ line: brokenLine }, "the audit log was changed from outside");

  const epoch = openEpoch(db, path.join(config.dataDir, "last-saved.mark"), log, clock.now());
  const live = createLive({ db, log, epoch: epoch.id, access, topics, heartbeatMs });
  const origins = new Set(config.addresses);
  const api = Router();
  api.use(guard(origins));
  addCommandRoutes(api, handlers, access, { db, clock, epoch, jobs, afterCommit });
  addReadRoutes(api, readers, access, { db, clock, epoch: epoch.id });
  api.get("/v1/live", live.route);
  api.get("/v1/live/tablet", live.tabletRoute);

  const server = createApp({ db, log, version: packageJson.version, api }).listen(config.port, config.host);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  for (const name of ["127.0.0.1", "localhost"]) origins.add(new URL(`http://${name}:${port}`).origin);
  // Last, so that a second copy of the program, which finds the port taken, runs no jobs.
  const worker = startWorker({ db, log, jobs, save: saveJobs(db, epoch, live.wake), now: clock.now });

  function afterCommit(): void {
    live.wake();
    void worker.wake();
  }

  return {
    port,
    async stop() {
      // Requests under way may finish, but not for ever.
      const closed = once(server, "close");
      server.close();
      live.stop();
      const giveUp = setTimeout(() => server.closeAllConnections(), STOP_WAIT_MS);
      await Promise.all([closed, worker.stop(STOP_WAIT_MS)]);
      clearTimeout(giveUp);
      db.close();
    },
  };
}
