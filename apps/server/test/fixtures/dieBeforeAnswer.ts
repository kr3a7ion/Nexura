// The hotel server, except that it is killed after a command is saved and before it is answered.
import express from "express";
import { pino } from "pino";
import { startServer } from "../../src/server.ts";
import { testParts } from "../testParts.ts";

express.response.json = () => {
  process.kill(process.pid, "SIGKILL");
  throw new Error("still alive");
};

const config = { dataDir: process.argv[2]!, host: "127.0.0.1", port: 0, addresses: [], logLevel: "silent" };
const { port } = await startServer(config, pino({ level: "silent" }), testParts);
console.log(port);
