import assert from "node:assert/strict";
import { onTestFinished } from "vitest";

export interface Message { id?: string; event: string; data: any }

/** Reads the live stream the way a browser does. */
export async function openStream(url: string, headers: Record<string, string>, path = "live") {
  const cut = new AbortController();
  onTestFinished(() => cut.abort());
  const res = await fetch(`${url}/v1/${path}`, { headers, signal: cut.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);

  const messages = (async function* (): AsyncGenerator<Message> {
    let text = "";
    for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
      const parts = (text + chunk).split("\n\n");
      text = parts.pop()!;
      for (const part of parts) {
        const fields = Object.fromEntries(part.split("\n").map((line) => line.split(/: (.*)/s).slice(0, 2)));
        yield { id: fields.id, event: fields.event, data: JSON.parse(fields.data) };
      }
    }
  })();
  const nextOfAny = async () => (await messages.next()).value as Message | undefined;
  /** Without "access", which has tests of its own. */
  const next = async () => {
    let message = await nextOfAny();
    while (message?.event === "access") message = await nextOfAny();
    return message;
  };
  return { next, nextOfAny, cut: () => cut.abort() };
}
