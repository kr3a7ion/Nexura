import express, { type Express, type Router } from "express";
import type { Logger } from "pino";
import type { Db } from "../kernel/db.ts";
import { readBody } from "./body.ts";
import { errorHandler, notFound } from "./errors.ts";
import { health } from "./health.ts";
import { requestId } from "./requestId.ts";
import { requestLog } from "./requestLog.ts";

export interface AppOptions {
  db: Db;
  log: Logger;
  version: string;
  /** The commands, the reads and the live stream. */
  api: Router;
}

export function createApp({ db, log, version, api }: AppOptions): Express {
  const app = express();
  app.disable("x-powered-by");

  // Before the body is read, so that a refused body still has an id and a log line.
  app.use(requestId);
  app.use(requestLog(log));
  app.use((_req, res, next) => {
    res.set({ "cache-control": "no-store", "x-content-type-options": "nosniff" });
    next();
  });
  app.use(readBody);

  app.get("/v1/health", health(db, version));
  app.use(api);

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
