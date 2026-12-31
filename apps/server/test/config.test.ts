import assert from "node:assert/strict";
import path from "node:path";
import { test } from "vitest";
import { loadConfig } from "../src/config.ts";

test("needs only the data folder, and listens to this computer alone until told otherwise", () => {
  assert.deepEqual(loadConfig({ HMS_DATA_DIR: "data" }), {
    dataDir: path.resolve("data"),
    addresses: [],
    host: "127.0.0.1",
    port: 4100,
    logLevel: "info",
  });
});

test("reads every setting", () => {
  const config = loadConfig({ HMS_DATA_DIR: "data", HMS_HOST: "0.0.0.0", HMS_PORT: "8443", HMS_LOG_LEVEL: "debug" });
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8443);
  assert.equal(config.logLevel, "debug");
});

test("names the setting that is missing or wrong", () => {
  assert.throws(() => loadConfig({}), /HMS_DATA_DIR/);
  assert.throws(() => loadConfig({ HMS_DATA_DIR: "" }), /HMS_DATA_DIR/);
  assert.throws(() => loadConfig({ HMS_DATA_DIR: "data", HMS_PORT: "" }), /HMS_PORT/);
  assert.throws(() => loadConfig({ HMS_DATA_DIR: "data", HMS_PORT: "70000" }), /HMS_PORT/);
  assert.throws(() => loadConfig({ HMS_DATA_DIR: "data", HMS_LOG_LEVEL: "loud" }), /HMS_LOG_LEVEL/);
});

test("the addresses staff open are cut down to what a browser names, and a wrong one is refused", () => {
  const { addresses } = loadConfig({ HMS_DATA_DIR: "data", HMS_ADDRESSES: "https://Hotel.example:443/login, https://10.0.0.5:4100" });
  assert.deepEqual(addresses, ["https://hotel.example", "https://10.0.0.5:4100"]);
  for (const wrong of ["hotel.example", "ftp://hotel.example", "*"]) {
    assert.throws(() => loadConfig({ HMS_DATA_DIR: "data", HMS_ADDRESSES: wrong }), /HMS_ADDRESSES/);
  }
});
