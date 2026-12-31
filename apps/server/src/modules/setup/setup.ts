import * as contract from "@hms/contract/setup/setup";
import type { Db } from "../../kernel/db.ts";
import { handle, handlePrepared, type Handler } from "../../runner/handler.ts";
import { answer } from "../../runner/reader.ts";
import {
  addPerson, mustBeStrong, newResetCode, plainCode, saveResetCode, setDepartmentsOn, startSession, whoLosesDepartment, type Passwords,
} from "../people/public.ts";
import { changeHotel, mustBeCurrent, readHotel } from "../settings/public.ts";

const NOT_YOURS = "Only a hotel manager sets the hotel up.";
const hasPeople = (db: Db) => db.prepare("SELECT 1 FROM staff").get() !== undefined;

const start = answer(contract.start, (_query, { db, epoch }) => {
  const { name, setUpAt } = readHotel(db);
  return { hotelName: name, hasOwner: hasPeople(db), isSetUp: setUpAt !== null, epoch };
});

const setDepartments = handle(contract.setDepartments, ({ version, departments }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", NOT_YOURS);
  mustBeCurrent(context, version);
  const loses = whoLosesDepartment(db, departments);
  if (loses) {
    throw refuse("DEPARTMENT_IN_USE", `${loses.name} works in ${loses.department}. Keep it on, or change their role first.`);
  }
  return changeHotel(context, () => setDepartmentsOn(db, departments));
});

const finish = handle(contract.finish, (_input, context) => {
  const { db, now, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", NOT_YOURS);
  const { name, setUpAt } = readHotel(db);
  if (setUpAt !== null) throw refuse("ALREADY_SET_UP", "This hotel is already set up.");
  if (!name) throw refuse("NOT_READY", "Enter the hotel's name first.");
  return changeHotel(context, () => db.prepare("UPDATE hotel SET set_up_at = ?").run(now));
});

export const setupReaders = [start];

export function setupHandlers(passwords: Passwords): Handler[] {
  const createOwner = handlePrepared(
    contract.createOwner,
    async ({ username, password }, { db, refuse }) => {
      if (hasPeople(db)) throw refuse("ALREADY_SET_UP", "This hotel already has an owner. Sign in instead.");
      if (passwords.isBusy()) throw refuse("BUSY", "The server is busy. Try again in a moment.");
      mustBeStrong(password, username, refuse);
      const resetCode = newResetCode();
      return { resetCode, hash: await passwords.hash(password), codeHash: await passwords.hash(plainCode(resetCode)) };
    },
    ({ name, username }, context, { hash, resetCode, codeHash }) => {
      const { db, now, refuse } = context;
      // Checked again under the write lock: of two people at once, one is the owner.
      if (hasPeople(db)) throw refuse("ALREADY_SET_UP", "This hotel already has an owner. Sign in instead.");
      const personId = addPerson(context, { name, username, role: "MGT", passwordHash: hash, mustChange: false, createdBy: null });
      saveResetCode(db, personId, codeHash, now);
      startSession(context, personId);
      return { resetCode };
    },
  );
  return [createOwner, setDepartments, finish];
}
