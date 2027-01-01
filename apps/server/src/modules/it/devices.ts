import crypto from "node:crypto";
import * as contract from "@hms/contract/it/devices";
import type { AppError } from "../../kernel/appError.ts";
import type { Identity } from "../../runner/access.ts";
import { handle } from "../../runner/handler.ts";
import { answer } from "../../runner/reader.ts";
import { DEVICE_COOKIE, DEVICE_MS, endSessionsOn, hashToken, moveSession, newToken } from "../people/public.ts";
import { closeDesk } from "../signature/public.ts";

function mustBeIt({ role }: Identity, refuse: (code: "NOT_YOURS", message: string) => AppError): void {
  if (role !== "IT" && role !== "MGT") throw refuse("NOT_YOURS", "Only IT or a manager looks after devices.");
}

const registerDevice = handle(contract.registerDevice, ({ name }, { db, now, person, deviceId, changed, refuse, setCookie }) => {
  mustBeIt(person, refuse);
  if (deviceId) throw refuse("ALREADY_REGISTERED", "This device is already registered.");
  if (db.prepare("SELECT 1 FROM devices WHERE lower(name) = lower(?) AND removed_at IS NULL").get(name)) {
    throw refuse("NAME_TAKEN", `There is already a device called ${name}.`, { field: "name" });
  }
  const id = crypto.randomUUIDv7();
  const token = newToken();
  db.prepare("INSERT INTO devices (id, name, token_hash, created_at, created_by) VALUES (?, ?, ?, ?, ?)")
    .run(id, name, hashToken(token.reveal()), now, person.personId);
  moveSession(db, person.sessionId, id);
  setCookie(DEVICE_COOKIE, token, DEVICE_MS);
  changed({ topic: "devices", record: "device", id, version: 1, before: null, after: { name } });
  return { deviceId: id };
});

const removeDevice = handle(contract.removeDevice, ({ deviceId }, context) => {
  const { db, now, person, changed, refuse } = context;
  mustBeIt(person, refuse);
  const device = db.prepare(`
    UPDATE devices SET removed_at = ?, version = version + 1 WHERE id = ? AND removed_at IS NULL RETURNING name, version`)
    .get(now, deviceId) as { name: string; version: number } | undefined;
  if (!device) throw refuse("NO_SUCH_DEVICE", "There is no such device.");
  endSessionsOn(db, deviceId);
  closeDesk(context, deviceId);
  changed({ topic: "devices", record: "device", id: deviceId, version: device.version, before: { name: device.name }, after: null });
  return {};
});

const devices = answer(contract.devices, (_query, { db, person }) => {
  const rows = db.prepare("SELECT id, name, created_at AS registeredAt FROM devices WHERE removed_at IS NULL ORDER BY id")
    .all() as { id: string; name: string; registeredAt: number }[];
  return { items: rows.map((row) => ({ ...row, isThisOne: row.id === person.deviceId })) };
});

export const deviceHandlers = [registerDevice, removeDevice];
export const deviceReaders = [devices];
