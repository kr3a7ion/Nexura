import assert from "node:assert/strict";
import { EPOCH_HEADER, KEY_HEADER } from "@hms/contract/command";
import type { Role } from "@hms/contract/people/departments";
import type { Parts } from "../src/parts.ts";
import { openStream } from "./stream.ts";
import { tempDir } from "./tempDir.ts";
import { quickParts } from "./testParts.ts";
import { currentEpoch, startTestServer, type TestServer } from "./testServer.ts";

let keys = 0;

/** A browser at a desk. It keeps the server's cookies, and nothing else signs it in. */
export class Browser {
  readonly cookies = new Map<string, string>();
  /** The last answer's own words about its cookies. */
  setCookies: string[] = [];
  readonly server: TestServer;

  constructor(server: TestServer) {
    this.server = server;
  }

  headers(): Record<string, string> {
    return { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") };
  }

  async send(name: string, input: unknown = {}, headers: Record<string, string> = {}) {
    const { url, db } = this.server;
    const res = await fetch(`${url}/v1/commands/${name}`, {
      method: "POST",
      headers: {
        ...this.headers(), "content-type": "application/json", origin: url,
        [KEY_HEADER]: `browser-key-${++keys}`, [EPOCH_HEADER]: currentEpoch(db), ...headers,
      },
      body: JSON.stringify(input),
    });
    this.setCookies = res.headers.getSetCookie();
    for (const cookie of this.setCookies) {
      const [, cookieName, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value) this.cookies.set(cookieName!, value);
      else this.cookies.delete(cookieName!);
    }
    return { status: res.status, body: (await res.json()) as any };
  }

  /** Sends a command that must be done. */
  async do(name: string, input?: unknown) {
    const { status, body } = await this.send(name, input);
    assert.equal(status, 200, `${name}: ${JSON.stringify(body)}`);
    return body;
  }

  /** Sends a command that must be refused, and returns the code. */
  async refused(name: string, input?: unknown): Promise<string> {
    const { status, body } = await this.send(name, input);
    assert.notEqual(status, 200, `${name} was done`);
    return body.error.code;
  }

  async read(path: string) {
    const res = await fetch(`${this.server.url}/v1/${path}`, { headers: this.headers() });
    return { status: res.status, body: (await res.json()) as any };
  }

  signIn(username: string, password: string) {
    return this.send("people.signIn", { username, password });
  }

  listen(after?: string, path?: string) {
    return openStream(this.server.url, { ...this.headers(), ...(after && { "last-event-id": after }) }, path);
  }
}

export const OWNER = { name: "Olu Ade", username: "olu.ade", password: "palmview2026" };

/** A hotel whose owner has signed in at the first desk. */
export async function openHotel(parts: Parts = quickParts) {
  const server = await startTestServer(tempDir(), parts);
  const owner = new Browser(server);
  const { resetCode } = await owner.do("setup.createOwner", OWNER);

  /** Adds a person who has chosen a password, signed in at a desk of their own. */
  async function hire(role: Role, username: string = role.toLowerCase()) {
    const desk = new Browser(server);
    const { personId, temporaryPassword } = await owner.do("people.createUser", { name: `Person ${username}`, username, role });
    const password = `${username.length}long-enough`;
    assert.equal((await desk.signIn(username, temporaryPassword)).status, 200);
    await desk.do("people.changePassword", { current: temporaryPassword, next: password });
    return { desk, personId: personId as string, username, password };
  }

  /** Within a day of getting a password, an account counts as whoever gave it when something needs a second person. */
  const aDayPasses = () => { server.db.prepare("UPDATE password_givers SET at = at - 86400000").run(); };

  const ownerId = (await owner.read("people/me")).body.personId as string;
  return { server, owner, ownerId, resetCode: resetCode as string, hire, aDayPasses };
}
