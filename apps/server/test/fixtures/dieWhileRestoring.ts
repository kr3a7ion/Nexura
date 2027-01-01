// The hotel server on an empty folder, which is killed before or after the so-manieth time it gives a file its final name.
// It prints its port, and then each name. With 0 it lives.
import fs from "node:fs";
import { pino } from "pino";
import { startServer } from "../../src/server.ts";
import { quickParts } from "../testParts.ts";

const [dataDir, dieAt, when] = process.argv.slice(2) as [string, string, "before" | "after"];
const { renameSync } = fs;
let renames = 0;
const die = (moment: string) => { if (renames === Number(dieAt) && when === moment) process.kill(process.pid, "SIGKILL"); };
const config = { dataDir, host: "127.0.0.1", port: 0, addresses: [], logLevel: "silent" };
const { port } = await startServer(config, pino({ level: "silent" }), quickParts);
console.log(port);
fs.renameSync = (from, to) => {
  renames++;
  die("before");
  renameSync(from, to);
  fs.writeSync(1, "renamed\n");
  die("after");
};
