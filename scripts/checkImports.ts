// Fails when a module of the server uses another module's private files, or when
// anything but kernel/db.ts uses the database driver.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const DRIVER = "better-sqlite3";

/** The department a path belongs to, and the path inside it. */
function moduleOf(file: string): { name: string; inside: string } | undefined {
  const [, name, inside] = /^modules\/([^/]+)\/(.+)$/.exec(file) ?? [];
  return name && inside ? { name, inside } : undefined;
}

function isBad(file: string, imported: string): boolean {
  if (imported === DRIVER) return file !== "kernel/db.ts";
  if (!imported.startsWith(".")) return false;
  const from = moduleOf(file);
  const to = moduleOf(path.posix.join(path.posix.dirname(file), imported));
  return from !== undefined && to !== undefined && from.name !== to.name && to.inside !== "public.ts";
}

export function findBadImports(srcDir: string): string[] {
  const files = fs.readdirSync(srcDir, { recursive: true, encoding: "utf8" })
    .map((file) => file.replaceAll(path.sep, "/"))
    .filter((file) => file.endsWith(".ts"));
  return files.sort().flatMap((file) => {
    const { importedFiles } = ts.preProcessFile(fs.readFileSync(path.join(srcDir, file), "utf8"));
    return importedFiles
      .filter(({ fileName }) => isBad(file, fileName))
      .map(({ fileName }) => `${file} imports ${fileName}`);
  });
}

if (import.meta.main) {
  const found = findBadImports(path.join(import.meta.dirname, "..", "apps", "server", "src"));
  for (const line of found) console.error(line);
  console.log(found.length === 0 ? "No forbidden imports." : "A module may use only another module's public.ts.");
  process.exitCode = found.length === 0 ? 0 : 1;
}
