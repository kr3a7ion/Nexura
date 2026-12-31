import path from "node:path";
import { brand } from "@hms/contract/brand";
import { loadConfig } from "./config.ts";
import { createLog } from "./kernel/log.ts";
import { startServer } from "./server.ts";

const config = loadConfig(process.env);
const { log } = createLog({ dir: path.join(config.dataDir, "logs"), level: config.logLevel });

// Any error nobody caught, here or later, ends the program. This writes the reason to the log first.
process.on("uncaughtExceptionMonitor", (err) => log.fatal({ err }, "server crashed"));

const { port, stop } = await startServer(config, log);
log.info({ host: config.host, port }, `${brand.name} server started`);

// The Windows service stops a program with Ctrl+C, which is SIGINT.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    log.info({ signal }, "stopping");
    await stop();
    log.info("stopped");
  });
}
