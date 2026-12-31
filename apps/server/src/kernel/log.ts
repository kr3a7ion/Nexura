import fs from "node:fs";
import path from "node:path";
import { pino, stdSerializers, type Bindings, type Logger } from "pino";

const DAYS_KEPT = 30;
const DEEPEST = 6;

// Field names whose values never reach the log, compared without "_" and "-". Put values in
// fields, never in the message: a message is not masked.
const MASKED = new RegExp(
  "password|passcode|secret|token|cookie|authorization|signature|phone|email|address|birth|passport" +
    "|(id|nin|bvn)(number|no)$|^(nin|bvn)$|(pin|door|rescue|reset)code$|(pin|otp)$" +
    "|^guest$|^surname$|^(first|middle|last|full|guest)?name$",
  "i",
);

/** Only known fields: libraries hang request bodies and settings on their errors. */
function describeError(err: Error): Record<string, unknown> {
  const { type, message, stack } = stdSerializers.err(err);
  return { type, message, stack, code: (err as { code?: unknown }).code };
}

export function mask(value: unknown, depth = 0): unknown {
  if (value instanceof Error) return describeError(value);
  if (typeof value !== "object" || value === null || "toJSON" in value) return value;
  if (depth === DEEPEST) return "[too deep]";
  if (Array.isArray(value)) return value.map((item) => mask(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      MASKED.test(key.replace(/[_-]/g, "")) ? "[masked]" : mask(item, depth + 1),
    ]),
  );
}

function fileName(day: Date): string {
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `server-${day.getFullYear()}-${month}-${date}.log`;
}

/** Writes to one file a day in `dir`, and keeps the newest thirty. */
export function dailyFile(dir: string, now: () => Date): { write(line: string): void; close(): void } {
  let openName = "";
  let fd: number | undefined;

  function close(): void {
    if (fd !== undefined) fs.closeSync(fd);
    fd = undefined;
    openName = "";
  }

  function changeTo(name: string): void {
    close();
    fs.mkdirSync(dir, { recursive: true });
    fd = fs.openSync(path.join(dir, name), "a");
    openName = name;
    const files = fs.readdirSync(dir).filter((file) => /^server-[\d-]+\.log$/.test(file)).sort();
    for (const old of files.slice(0, -DAYS_KEPT)) fs.unlinkSync(path.join(dir, old));
  }

  return {
    write(line) {
      try {
        const name = fileName(now());
        if (name !== openName) changeTo(name);
        fs.writeSync(fd!, line);
      } catch (err) {
        // A full disk must not turn a guest away. The line still went to the console.
        process.stderr.write(`Could not write the log file: ${err}\n`);
      }
    },
    close,
  };
}

/** Logs to the console and to a daily file. */
export function createLog(options: { dir: string; level: string }): { log: Logger; close: () => void } {
  const file = dailyFile(options.dir, () => new Date());
  const log = pino(
    {
      level: options.level,
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label) => ({ level: label }),
        log: (fields) => mask(fields) as Record<string, unknown>,
      },
      // mask has already described the error. Pino's own version would do it a second time.
      serializers: { err: (err) => err },
    },
    {
      write(line) {
        process.stdout.write(line);
        file.write(line);
      },
    },
  );
  // Pino's formatters skip the fields given to a child log. Every child inherits this one.
  const makeChild = log.child;
  log.child = function (this: Logger, fields: Bindings, ...rest: []) {
    return makeChild.call(this, mask(fields) as Bindings, ...rest);
  } as typeof log.child;
  return { log, close: file.close };
}
