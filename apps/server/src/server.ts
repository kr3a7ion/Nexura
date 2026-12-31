import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Logger } from "pino";
import packageJson from "../package.json" with { type: "json" };
import type { Config } from "./config.ts";
import { createApp } from "./http/app.ts";
import { openDatabase } from "./kernel/db.ts";
import { runMigrations } from "./kernel/migrate.ts";

const STOP_WAIT_MS = 5000;

/** Opens the database and starts listening. Returns how to stop. */
export async function startServer(config: Config, log: Logger): Promise<{ port: number; stop: () => Promise<void> }> {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase(path.join(config.dataDir, "hotel.db"));
  try {
    runMigrations(db, {
      migrationsDir: path.join(import.meta.dirname, "migrations"),
      backupDir: path.join(config.dataDir, "backups"),
      log,
    });

    const server = createApp({ db, log, version: packageJson.version }).listen(config.port, config.host);
    await once(server, "listening");

    return {
      port: (server.address() as AddressInfo).port,
      async stop() {
        // Requests under way may finish, but not for ever.
        const closed = once(server, "close");
        server.close();
        const giveUp = setTimeout(() => server.closeAllConnections(), STOP_WAIT_MS);
        await closed;
        clearTimeout(giveUp);
        db.close();
      },
    };
  } catch (err) {
    db.close();
    throw err;
  }
}
