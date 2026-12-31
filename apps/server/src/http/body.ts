import express, { type RequestHandler } from "express";
import { AppError } from "../kernel/appError.ts";

const readJson = express.json({ limit: "256kb" });

/** Reads a JSON body. One that is too big or unreadable is the caller's mistake, not a fault of the server. */
export const readBody: RequestHandler = (req, res, next) => {
  readJson(req, res, (err?: unknown) => {
    const status = (err as { status?: number } | undefined)?.status ?? 0;
    if (status === 413) next(new AppError(413, "PAYLOAD_TOO_LARGE", "That is too much to send at once."));
    else if (status >= 400 && status < 500) next(new AppError(400, "INVALID_REQUEST", "The server could not read this request."));
    else next(err);
  });
};
