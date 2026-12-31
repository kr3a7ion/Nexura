import assert from "node:assert/strict";
import { test } from "vitest";
import { brand } from "../brand/brand.ts";

test("every name used on a screen or by the installer is filled in", () => {
  for (const key of ["name", "product", "tagline", "slug", "serviceDisplayName", "certificateName", "localHost"] as const) {
    assert.notEqual(brand[key], "", key);
  }
});

test("the slug is safe in a folder, file and host name", () => {
  assert.match(brand.slug, /^[a-z][a-z0-9]*$/);
  assert.equal(brand.localHost, `hotel.${brand.slug}.internal`);
});
