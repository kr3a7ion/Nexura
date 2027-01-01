import type { Audience } from "@hms/contract/command";
import { TOPICS_WITHOUT_ID, type LiveChange } from "@hms/contract/live";
import type { Request, RequestHandler, Response } from "express";
import type { Logger } from "pino";
import { AppError } from "../kernel/appError.ts";
import type { Db } from "../kernel/db.ts";
import { admit, asker, mayOpen, type Access } from "../runner/access.ts";

const AT_ONCE = 500;
/** One tab holds the stream for the others, so this is a person at ten computers. */
const PER_PERSON = 10;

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
  /** For a tablet: only the news of its own desk. */
  tabletRoute: RequestHandler;
  /** Sends what was saved since the last time. */
  wake(): void;
  /** Ends every stream. */
  stop(): void;
}

/** Who is at the other end, and what is for them. */
interface Listener {
  id: string;
  /** What a person can open now. */
  access: string;
  /** What of it they are told, or null. */
  hears(event: LiveChange): LiveChange | null;
}

interface Stream {
  res: Response;
  /** Asked again each time. Null ends the stream. */
  find(): Listener | null;
  listenerId: string;
  /** As it was when it was last looked at. */
  access: string;
  /** The last event this screen was offered. */
  seq: number;
}

const ACCESS_CHANGED = "event: access\ndata: {}\n\n";

/** Tells open screens what changed (section 6.3). Each stream reads the events table from its own place. */
export function createLive({ db, log, epoch, access, topics, heartbeatMs }: LiveOptions): Live {
  const streams = new Set<Stream>();
  const after = db.prepare(
    "SELECT epoch, seq, topic, record, record_id AS id, version, at FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
  );
  const lastSeq = db.prepare("SELECT coalesce(max(seq), 0) FROM sqlite_sequence WHERE name = 'events'").pluck();
  const oldestSeq = db.prepare("SELECT min(seq) FROM events").pluck();

  function findPerson(req: Request): Listener | null {
    const person = access.identify(req);
    if (!person) return null;
    const { personId, role, level, screens } = person;
    return {
      id: personId,
      access: JSON.stringify([role, level, ...screens]),
      hears(event) {
        const opens = (audiences: typeof topics) => Object.hasOwn(audiences, event.topic) && mayOpen(person, audiences[event.topic]);
        if (opens(topics)) return event;
        return opens(TOPICS_WITHOUT_ID) ? { ...event, id: "" } : null;
      },
    };
  }

  function findTablet(req: Request): Listener | null {
    const tablet = access.tabletOf(req);
    return tablet && { id: tablet.tabletId, access: "", hears: (event) => (event.topic === "signing" && event.id === tablet.deskId ? event : null) };
  }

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
    const { res } = stream;
    // Also when there is nothing to tell: the change may have been that this person's session ended.
    const listener = stream.find();
    if (!listener) return end(stream);
    if (listener.access !== stream.access) {
      stream.access = listener.access;
      res.write(ACCESS_CHANGED);
    }
    // A slow screen gets the rest when it has taken in what was sent.
    while (streams.has(stream) && !res.writableNeedDrain) {
      const events = after.all(stream.seq, AT_ONCE) as LiveChange[];
      if (events.length === 0) return;
      for (const event of events) {
        stream.seq = event.seq;
        const heard = listener.hears(event);
        if (!heard) continue;
        res.write(`id: ${epoch}:${event.seq}\nevent: change\ndata: ${JSON.stringify(heard)}\n\n`);
      }
    }
  }

  function end(stream: Stream): void {
    streams.delete(stream);
    // What a slow screen has not taken in yet, it does not get any more.
    if (stream.res.writableNeedDrain) stream.res.destroy();
    else stream.res.end();
  }

  function beat(stream: Stream): void {
    if (!stream.find()) end(stream);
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

  const routeFor = (callers: "everyone" | "tablet", find: (req: Request) => Listener | null): RequestHandler => (req, res) => {
    admit(asker(access, req), callers);
    const listener = find(req)!;
    if ([...streams].filter(({ listenerId }) => listenerId === listener.id).length >= PER_PERSON) {
      throw new AppError(429, "TOO_MANY_STREAMS", "You are signed in on too many screens. Close one of them first.");
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    const place = placeOf(req);
    const stream: Stream = { res, find: () => find(req), listenerId: listener.id, access: listener.access, seq: place ?? (lastSeq.get() as number) };
    if (place === null) res.write(`id: ${epoch}:${stream.seq}\nevent: reload\ndata: {}\n\n`);
    else if (callers === "everyone") res.write(ACCESS_CHANGED);
    streams.add(stream);
    res.on("drain", () => guarded(sendNew, stream));
    res.on("close", () => streams.delete(stream));
    guarded(sendNew, stream);
  };

  return {
    route: routeFor("everyone", findPerson),
    tabletRoute: routeFor("tablet", findTablet),
    wake() {
      for (const stream of streams) guarded(sendNew, stream);
    },
    stop() {
      clearInterval(timer);
      for (const stream of streams) end(stream);
    },
  };
}
