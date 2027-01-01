import assert from "node:assert/strict";
import { EPOCH_HEADER, KEY_HEADER } from "@hms/contract/command";
import { onTestFinished, vi } from "vitest";
import { databaseIn } from "../src/kernel/dataFolder.ts";
import { openDatabase } from "../src/kernel/db.ts";
import { Browser, OWNER } from "./hotel.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { startTestServer, type TestServer } from "./testServer.ts";

/** Makes and lists the backups of a hotel. */
export function backupsOf({ owner, server }: { owner: Browser; server: TestServer }) {
  const look = async () => (await owner.read("it/backups")).body;
  /** Waits until one more backup that someone asked for was made or failed, and returns it with its file. */
  async function next(ask: () => Promise<unknown>) {
    const before = (await look()).items[0]?.id ?? 0;
    await ask();
    const item = await vi.waitFor(async () => {
      const [newest] = (await look()).items;
      assert.ok((newest?.id ?? 0) > before && newest.by, "no backup came");
      return newest;
    }, { timeout: 20_000, interval: 50 });
    return { ...item, file: server.db.prepare("SELECT file FROM backups WHERE id = ?").pluck().get(item.id) as string };
  }
  const backUp = () => next(() => owner.do("it.backUpNow"));
  return { look, next, backUp };
}

/** Gives a hotel a rescue code and a folder first. */
export async function withBackups(hotel: { owner: Browser; server: TestServer }, folder = tempDir()) {
  const { owner } = hotel;
  const { look, next, backUp } = backupsOf(hotel);
  /** A new code, which the owner has not typed back. */
  const printCode = async () => (await owner.do("it.makeRescueCode", { password: OWNER.password })).rescueCode as string;
  const makeCode = async () => {
    const rescueCode = await printCode();
    await owner.do("it.confirmRescueCode", { rescueCode });
    return rescueCode;
  };
  const rescueCode = await makeCode();
  const first = await next(() => owner.do("it.setBackupFolder", { folder }));
  return { folder, look, printCode, makeCode, next, backUp, rescueCode, first };
}

/** A second computer with nothing on it but this program. */
export async function emptyServer() {
  const server = await startTestServer(tempDir(), quickParts);
  // Windows can't replace a file that the test holds open.
  server.db.close();
  const start = async () => (await fetch(`${server.url}/v1/setup/start`)).json() as Promise<any>;
  const { epoch } = await start();
  let keys = 0;

  async function restore(file: string, rescueCode: string) {
    const res = await fetch(`${server.url}/v1/commands/setup.restore`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: server.url, [KEY_HEADER]: `restore-${++keys}`, [EPOCH_HEADER]: epoch },
      body: JSON.stringify({ file, rescueCode, by: "Bayo Cole" }),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  const refused = async (...input: Parameters<typeof restore>) => {
    const { status, body } = await restore(...input);
    assert.notEqual(status, 200, "it was restored");
    assert.equal((await start()).hasOwner, false, "there is still no hotel");
    return body.error.code as string;
  };
  /** Restores, and returns the hotel with its owner signed in. */
  async function becomes(...input: Parameters<typeof restore>) {
    const { status, body } = await restore(...input);
    assert.equal(status, 200, JSON.stringify(body));
    const now = await vi.waitFor(async () => {
      const answer = await start();
      assert.notEqual(answer.epoch, epoch);
      return answer;
    }, { timeout: 10_000 });
    const db = openDatabase(databaseIn(server.dataDir));
    onTestFinished(() => { db.close(); });
    const restored = { ...server, db };
    const owner = new Browser(restored);
    assert.equal((await owner.signIn(OWNER.username, OWNER.password)).status, 200);
    return { server: restored, owner, start: now, restoredTo: body.restoredTo as number };
  }
  return { server, start, restore, refused, becomes };
}
