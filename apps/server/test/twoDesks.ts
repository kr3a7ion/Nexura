import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import readline from "node:readline";
import { onTestFinished } from "vitest";

/** Starts a program that does what each line tells it, and says in its next line how that went. */
export function startDesk(fixture: string, file: string, name: string) {
  const program = path.join(import.meta.dirname, "fixtures", fixture);
  const child = spawn(process.execPath, [program, file, name], { stdio: ["pipe", "pipe", "inherit"] });
  // Also when the test ran out of time. Until the program has ended, its files can't be deleted on Windows.
  onTestFinished(async () => {
    if (child.exitCode !== null) return;
    const ended = once(child, "exit");
    child.kill();
    await ended;
  });
  // A test that ran out of time may still tell it something.
  child.stdin.on("error", () => {});
  const lines = readline.createInterface({ input: child.stdout });
  return { answer: async () => (await once(lines, "line"))[0] as string, tell: (line: string) => child.stdin.write(`${line}\n`) };
}
