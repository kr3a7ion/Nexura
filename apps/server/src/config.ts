import path from "node:path";
import { z } from "zod";

/** Where the server keeps its files, and how it is reached. All settings come from the environment. */
const Settings = z.object({
  // Has no default, so that a hotel's records never land in a folder nobody chose.
  HMS_DATA_DIR: z.string().min(1),
  // This computer only. The installer opens it to the hotel network once HTTPS is set up.
  HMS_HOST: z.string().min(1).default("127.0.0.1"),
  HMS_PORT: z.string().regex(/^\d+$/, "must be a number").transform(Number).pipe(z.number().max(65535)).default(4100),
  // The addresses staff open, such as https://hotel.example:4100. This computer's own are always allowed.
  HMS_ADDRESSES: z.string().default("").transform((text) => text.split(",").map((part) => part.trim()).filter(Boolean))
    .pipe(z.array(z.url({ protocol: /^https?$/, error: "must be full addresses, separated by commas" })))
    .transform((addresses) => addresses.map((address) => new URL(address).origin)),
  HMS_LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export interface Config {
  dataDir: string;
  host: string;
  port: number;
  /** Where the hotel's own pages are, besides this computer. */
  addresses: string[];
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const settings = Settings.safeParse(env);
  if (!settings.success) {
    const problems = settings.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new Error(`Settings are missing or wrong. ${problems.join("; ")}`);
  }
  const { HMS_DATA_DIR, HMS_HOST, HMS_PORT, HMS_ADDRESSES, HMS_LOG_LEVEL } = settings.data;
  return { dataDir: path.resolve(HMS_DATA_DIR), host: HMS_HOST, port: HMS_PORT, addresses: HMS_ADDRESSES, logLevel: HMS_LOG_LEVEL };
}
