import * as contract from "@hms/contract/setup/setup";
import { calendarDay } from "../../kernel/businessDate.ts";
import { addNights } from "../../kernel/nights.ts";
import { handle, handlePrepared, type Handler } from "../../runner/handler.ts";
import { answer } from "../../runner/reader.ts";
import { lastRestore } from "../backups/public.ts";
import {
  addPerson, hasPeople, mustBeStrong, newPaperCode, plainCode, saveResetCode, setDepartmentsOn, startSession, whoLosesDepartment, type Passwords,
} from "../people/public.ts";
import { hasRooms, replaceRooms } from "../property/public.ts";
import { changeHotel, mustBeCurrent, readHotel } from "../settings/public.ts";

const NOT_YOURS = "Only a hotel manager sets the hotel up.";

const start = answer(contract.start, (_query, { db, epoch }) => {
  const { name, setUpAt } = readHotel(db);
  const restore = lastRestore(db);
  return { hotelName: name, hasOwner: hasPeople(db), isSetUp: setUpAt !== null, restored: restore && { at: restore.at, to: restore.to }, epoch };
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

const setBusinessDate = handle(contract.setBusinessDate, ({ version, businessDate }, context) => {
  const { db, now, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", NOT_YOURS);
  if (readHotel(db).setUpAt !== null) throw refuse("ALREADY_SET_UP", "Only closing a day moves the business date now.");
  mustBeCurrent(context, version);
  const today = calendarDay(now);
  if (businessDate < addNights(today, -31) || businessDate > addNights(today, 1)) {
    throw refuse("WRONG_DAY", "The business date is the day the hotel is on now. Choose a day in the last month, or tomorrow at the latest.");
  }
  return changeHotel(context, () => db.prepare("UPDATE hotel SET business_date = ?").run(businessDate));
});

const setRooms = handle(contract.setRooms, ({ types }, context) => {
  const { db, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", NOT_YOURS);
  if (readHotel(db).setUpAt !== null) throw refuse("ALREADY_SET_UP", "This hotel is already set up. Change its rooms in Room types.");
  replaceRooms(context, types);
  return {};
});

const finish = handle(contract.finish, (_input, context) => {
  const { db, now, person, refuse } = context;
  if (person.role !== "MGT") throw refuse("NOT_YOURS", NOT_YOURS);
  const { name, setUpAt, businessDate, details } = readHotel(db);
  if (setUpAt !== null) throw refuse("ALREADY_SET_UP", "This hotel is already set up.");
  if (!name || !details.address) throw refuse("NOT_READY", "Enter the hotel's name and address first.");
  if (!businessDate) throw refuse("NOT_READY", "Choose the business date first.");
  if (!hasRooms(db)) throw refuse("NOT_READY", "Add the hotel's rooms first.");
  return changeHotel(context, () => db.prepare("UPDATE hotel SET set_up_at = ?").run(now));
});

export const setupReaders = [start];

export function setupHandlers(passwords: Passwords): Handler[] {
  const createOwner = handlePrepared(
    contract.createOwner,
    async ({ username, password }, { db, refuse }) => {
      if (hasPeople(db)) throw refuse("ALREADY_SET_UP", "This hotel already has an owner. Sign in instead.");
      mustBeStrong(password, username, refuse);
      const resetCode = newPaperCode();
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
  return [createOwner, setBusinessDate, setRooms, setDepartments, finish];
}
