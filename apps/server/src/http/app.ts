import express, { type Express } from "express";
import type { Logger } from "pino";
import type { Db } from "../kernel/db.ts";
import { readBody } from "./body.ts";
import { errorHandler, notFound } from "./errors.ts";
import { health } from "./health.ts";
import { requestId } from "./requestId.ts";
import { requestLog } from "./requestLog.ts";

export function createApp({ db, log, version }: { db: Db; log: Logger; version: string }): Express {
  const app = express();
  app.disable("x-powered-by");

  // Before the body is read, so that a refused body still has an id and a log line.
  app.use(requestId);
  app.use(requestLog(log));
  app.use(readBody);

  app.get("/v1/health", health(db, version));

  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
