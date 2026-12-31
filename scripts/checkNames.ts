// Fails when the product's name is written anywhere but in the brand file, so that
// a new name stays a change of one file. The old name counts too.
import fs from "node:fs";
import path from "node:path";
import brand from "../packages/contract/brand/brand.json" with { type: "json" };

const BRAND_FILE = "packages/contract/brand/brand.json";

/** The old apps go in Part 26. Documents may use the name. */
const SKIPPED = [
  "apps/web",
  "apps/local-server",
  "apps/central-server",
  "apps/server/data",
  "docs",
  "guidelines",
  "README.md",
  "ROADMAP.md",
  "UI-ADOPTION-TRACKER.md",
  "dev.ps1",
];

const NEVER_OURS = new Set([".git", "node_modules"]);

function* filesIn(root: string, skipped: string[], dir = ""): Generator<string> {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const name = path.posix.join(dir, entry.name);
    if (NEVER_OURS.has(entry.name) || skipped.includes(name) || name === BRAND_FILE) continue;
    if (entry.isDirectory()) yield* filesIn(root, skipped, name);
    else if (entry.isFile()) yield name;
  }
}

/** Lists each place as "file:line", or "file" when the file's own name is at fault. */
export function findNames(root: string, names: string[], skipped: string[]): string[] {
  const wanted = names.map((name) => name.toLowerCase());
  const hasName = (text: string) => wanted.some((name) => text.toLowerCase().includes(name));
  const found: string[] = [];
  for (const file of filesIn(root, skipped)) {
    if (hasName(file)) found.push(file);
    const lines = fs.readFileSync(path.join(root, file), "utf8").split("\n");
    for (const [i, line] of lines.entries()) if (hasName(line)) found.push(`${file}:${i + 1}`);
  }
  return found.sort();
}

if (import.meta.main) {
  const root = path.join(import.meta.dirname, "..");
  const found = findNames(root, [brand.name, brand.slug, ...brand.formerNames], SKIPPED);
  for (const place of found) console.error(place);
  console.log(found.length === 0 ? "No product name outside the brand file." : `Use ${BRAND_FILE} instead.`);
  process.exitCode = found.length === 0 ? 0 : 1;
}
