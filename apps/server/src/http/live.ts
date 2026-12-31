import type { Audience } from "@hms/contract/command";
import type { LiveChange } from "@hms/contract/live";
import type { Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import type { Db } from "../kernel/db.ts";
import { mayOpen, type Access } from "../runner/access.ts";
import { refusal } from "../runner/refusal.ts";

const AT_ONCE = 500;

export interface LiveOptions {
  db: Db;
  log: Logger;
  epoch: string;
  access: Access;
  topics: Readonly<Record<string, Audience>>;
  heartbeatMs: number;
}

export interface Live {
  route: RequestHandler;
  /** Sends what was saved since the last time. */
  wake(): void;
  /** Ends every stream. */
  stop(): void;
}

interface Stream {
  req: Request;
  res: Response;
  /** The last event this screen was offered. */
  seq: number;
}

/** Tells open screens what changed (section 6.3). Each stream reads the events table from its own place. */
export function createLive({ db, log, epoch, access, topics, heartbeatMs }: LiveOptions): Live {
  const streams = new Set<Stream>();
  const after = db.prepare(
    "SELECT epoch, seq, topic, record, record_id AS id, version, at FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
  );
  const lastSeq = db.prepare("SELECT coalesce(max(seq), 0) FROM sqlite_sequence WHERE name = 'events'").pluck();
  const oldestSeq = db.prepare("SELECT min(seq) FROM events").pluck();

  /** Where a screen left off, or null when it cannot simply go on from there. */
  function placeOf(req: Request): number | null {
    const [, theirEpoch, theirSeq] = /^(.+):(\d{1,15})$/.exec(req.get("last-event-id") ?? "") ?? [];
    if (theirEpoch !== epoch) return null;
    const seq = Number(theirSeq);
    const last = lastSeq.get() as number;
    const oldest = (oldestSeq.get() as number | null) ?? last + 1;
    return seq >= oldest - 1 && seq <= last ? seq : null;
  }

  function sendNew(stream: Stream): void {
    const { req, res } = stream;
    // A slow screen gets the rest when it has taken in what was sent.
    while (streams.has(stream) && !res.writableNeedDrain) {
      const events = after.all(stream.seq, AT_ONCE) as LiveChange[];
      if (events.length === 0) return;
      const person = access.identify(req);
      if (!person) return end(stream);
      for (const event of events) {
        stream.seq = event.seq;
        if (!mayOpen(person, topics[event.topic])) continue;
        res.write(`id: ${epoch}:${event.seq}\nevent: change\ndata: ${JSON.stringify(event)}\n\n`);
      }
    }
  }

  function end(stream: Stream): void {
    streams.delete(stream);
    stream.res.end();
  }

  function beat(stream: Stream): void {
    if (!access.identify(stream.req)) end(stream);
    // It took in nothing for a whole beat. It can come back for the rest.
    else if (stream.res.writableNeedDrain) stream.res.destroy();
    else stream.res.write("event: heartbeat\ndata: {}\n\n");
  }

  /** An error costs one screen its stream, which it opens again. It never reaches the command or the server. */
  function guarded(serve: (stream: Stream) => void, stream: Stream): void {
    try {
      serve(stream);
    } catch (err) {
      log.error({ err }, "a live stream failed and was ended");
      streams.delete(stream);
      stream.res.destroy();
    }
  }

  const timer = setInterval(() => streams.forEach((stream) => guarded(beat, stream)), heartbeatMs).unref();

  return {
    route(req, res) {
      if (!access.identify(req)) throw refusal("NOT_SIGNED_IN", "Sign in first.");
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      const place = placeOf(req);
      const stream: Stream = { req, res, seq: place ?? (lastSeq.get() as number) };
      if (place === null) res.write(`id: ${epoch}:${stream.seq}\nevent: reload\ndata: {}\n\n`);
      else res.flushHeaders();
      streams.add(stream);
      res.on("drain", () => guarded(sendNew, stream));
      res.on("close", () => streams.delete(stream));
      guarded(sendNew, stream);
    },
    wake() {
      for (const stream of streams) guarded(sendNew, stream);
    },
    stop() {
      clearInterval(timer);
      for (const stream of streams) end(stream);
    },
  };
}
