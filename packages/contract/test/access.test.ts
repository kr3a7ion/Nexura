import assert from "node:assert/strict";
import { commands } from "@hms/contract/commands";
import { TOPICS, TOPICS_WITHOUT_ID } from "@hms/contract/live";
import { DEPARTMENT_IDS, DEPARTMENTS, homeOf, OPEN_TO_ALL, ROLE_CODES, SCREENS } from "@hms/contract/people/departments";
import { reads } from "@hms/contract/reads";
import { test } from "vitest";

/** Open to more people than those with a certain screen. Add to these only with a reason. */
const WIDER = {
  "setup.start": "public", // the first screen, before anyone signs in
  "setup.createOwner": "public", // works once, on an empty server
  "setup.backupsIn": "server computer", // an empty server, before there is anyone to sign in
  "setup.restore": "server computer",
  "people.signIn": "public",
  "people.useResetCode": "public",
  "signature.pairTablet": "public", // the code is the proof, and the tablet can then only show and return cards
  "signature.reportShown": "tablet",
  "signature.submitSignature": "tablet",
  "signature.tablet": "tablet",
  "people.signOut": "self",
  "people.changePassword": "self",
  "people.makeResetCode": "self",
  "people.me": "self",
  "it.clock": "everyone", // the warning is on every screen
  "settings.hotel": "everyone",
  "property.roomTypes": "everyone", // room numbers and types are on nearly every screen
  "property.rooms": "everyone",
  "property.taxes": "everyone", // the VAT rate is printed on every bill
  "approvals.approve": "everyone", // the server looks at who decides for the department, whatever screens they open
  "approvals.decline": "everyone",
  "approvals.askAgain": "everyone", // only who may give the command that was declined
  "approvals.waiting": "everyone", // each person's own list
  "housekeeping.confirmFoundItem": "everyone", // the server looks at who was named as the witness
  "housekeeping.declineFoundItem": "everyone",
  "housekeeping.toWitness": "everyone", // each person's own list
  foundItems: "everyone", // so that the witness hears of it: no names
  approvals: "everyone", // the event has no names or amounts
  hotel: "everyone",
  rooms: "everyone",
} as Record<string, string>;

test("every command, read and topic is for screens that exist, or is on the short list of wider ones", () => {
  const all = [...commands, ...reads, ...Object.entries(TOPICS).map(([name, screens]) => ({ name, screens }))];
  for (const screen of Object.values(TOPICS_WITHOUT_ID).flat()) assert.ok(SCREENS.includes(screen), screen);
  assert.ok(all.length > 25, "the lists were found");
  for (const { name, screens } of all) {
    if (typeof screens === "string") assert.equal(screens, WIDER[name], name);
    else {
      assert.ok(screens.length > 0 && !(name in WIDER), name);
      for (const screen of screens) assert.ok(SCREENS.includes(screen), `${name}: ${screen}`);
    }
  }
  for (const name of Object.keys(WIDER)) assert.ok(all.some((each) => each.name === name), `${name} is gone`);
  assert.equal(new Set(all.map(({ name }) => name)).size, all.length);
});

test("each role has a home the hotel cannot switch off under it, except those that help out everywhere", () => {
  const homes = Object.fromEntries(ROLE_CODES.map((role) => [role, homeOf(role)]));
  assert.deepEqual(homes, {
    MGT: undefined, FD: "front-office", RSV: "front-office", HK: "housekeeping", MX: "maintenance", RT: "restaurant-pos",
    FIN: "finance", STH: "inventory", SEC: "access-security", IT: undefined, FLT: "fleet", DRV: "fleet", HR: undefined,
  });
});

test("no screen that decides about access is open to all", () => {
  const deciding = ["settings-roles", "user-management", "staff-directory", "device-management", "hotel-config"];
  for (const screen of deciding) assert.ok(!OPEN_TO_ALL.includes(screen), screen);
  for (const id of DEPARTMENT_IDS) assert.equal(new Set(DEPARTMENTS[id].screens).size, DEPARTMENTS[id].screens.length, id);
});
