import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onTestFinished, test } from "vitest";
import { findBadImports } from "../checkImports.ts";
import { findNames } from "../checkNames.ts";

/** Makes a folder holding these files. */
function folder(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hms-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

test("a product name in code is found, in any letter case, in text and in file names", () => {
  const root = folder({
    "apps/server/src/a.ts": "// fine\nconst title = 'Acme Desk';\n",
    "apps/web/acmedesk.css": "",
    ".github/workflows/ci.yml": "name: OLDNAME\n",
    "packages/contract/brand/brand.json": '{ "name": "Acme Desk" }',
    "apps/server/src/good.ts": "const title = brand.name;\n",
  });
  assert.deepEqual(findNames(root, ["Acme Desk", "acmedesk", "OldName"], []), [
    ".github/workflows/ci.yml:1",
    "apps/server/src/a.ts:2",
    "apps/web/acmedesk.css",
  ]);
});

test("old apps, documents and installed packages are not checked for the name", () => {
  const root = folder({ "apps/old/a.ts": "Acme", "apps/older/a.ts": "Acme", "node_modules/x/a.js": "Acme" });
  assert.deepEqual(findNames(root, ["Acme"], ["apps/old"]), ["apps/older/a.ts:1"]);
});

test("a module may import its own files and another module's public file, nothing else of it", () => {
  const src = folder({
    "modules/finance/public.ts": "export const x = 1;",
    "modules/finance/rules.ts": "export const y = 1;",
    "modules/frontOffice/commands/checkIn.ts": [
      'import { x } from "../../finance/public.ts";',
      'import { rule } from "../rules.ts";',
      'import type { Y } from "../../finance/rules.ts";',
    ].join("\n"),
    "modules/frontOffice/queries.ts": 'export * from "../finance/schema.ts";',
    "modules/frontOffice/rules.ts": 'const m = await import("../finance/commands/pay.ts");',
    "runner/commands.ts": 'import { pay } from "../modules/finance/commands/pay.ts";',
  });
  assert.deepEqual(findBadImports(src), [
    "modules/frontOffice/commands/checkIn.ts imports ../../finance/rules.ts",
    "modules/frontOffice/queries.ts imports ../finance/schema.ts",
    "modules/frontOffice/rules.ts imports ../finance/commands/pay.ts",
  ]);
});

test("only kernel/db.ts may use the database driver, so every connection has the safe settings", () => {
  const src = folder({
    "kernel/db.ts": 'import Database from "better-sqlite3";',
    "modules/finance/queries.ts": 'import Database from "better-sqlite3";',
  });
  assert.deepEqual(findBadImports(src), ["modules/finance/queries.ts imports better-sqlite3"]);
});
