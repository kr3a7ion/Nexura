import * as contract from "@hms/contract/people/accounts";
import { ROLES, type Role } from "@hms/contract/people/departments";
import type { AppError } from "../../../kernel/appError.ts";
import type { Db } from "../../../kernel/db.ts";
import { handle, handlePrepared, type Handler } from "../../../runner/handler.ts";
import { temporaryPassword, type Passwords } from "../passwords.ts";
import {
  addPerson, changePerson, departmentOff, getAccount, getPerson, isManagers, mustManage, rememberGiver, removePerson, setPassword,
} from "../people.ts";
import { dropApprover } from "../../approvals/public.ts";
import { endSessions } from "../sessions.ts";
import { clearTries } from "../tries.ts";

const DAY_MS = 24 * 60 * 60_000;
const LATEST_AHEAD_DAYS = 90;

function mustBeOn(db: Db, role: Role, refuse: (code: "DEPARTMENT_OFF", message: string) => AppError): void {
  const off = departmentOff(db, role);
  if (off) throw refuse("DEPARTMENT_OFF", `This hotel has ${off} switched off. Switch it on first.`);
}

export function accountHandlers(passwords: Passwords): Handler[] {
  async function newTemporary() {
    const password = temporaryPassword();
    return { password, hash: await passwords.hash(password) };
  }

  const createUser = handlePrepared(
    contract.createUser,
    newTemporary,
    ({ name, username, role }, context, { password, hash }) => {
      const { db, person: by, refuse } = context;
      if (!isManagers(by.role)) throw refuse("NOT_YOURS", "Only HR, IT or a manager can create accounts.");
      if (isManagers(role) && by.role !== "MGT") {
        throw refuse("NOT_YOURS", "Only a manager can create manager, IT or HR accounts.");
      }
      mustBeOn(db, role, refuse);
      if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) {
        throw refuse("USERNAME_TAKEN", "That username is taken.", { field: "username" });
      }
      const personId = addPerson(context, { name, username, role, passwordHash: hash, mustChange: true, createdBy: by.personId });
      return { personId, username, temporaryPassword: password };
    },
  );

  const removeNewUser = handle(contract.removeNewUser, ({ personId }, context) => {
    const { person: by, refuse } = context;
    if (by.role !== "MGT") throw refuse("NOT_YOURS", "Only a manager removes an account.");
    if (getAccount(context, personId).firstSignedInAt !== null) {
      throw refuse("HAS_SIGNED_IN", "That person has already signed in. Mark them as left instead.");
    }
    removePerson(context, personId);
    return {};
  });

  const resetPassword = handlePrepared(
    contract.resetPassword,
    newTemporary,
    ({ personId }, context, { password, hash }) => {
      const { db, now, person: by, refuse } = context;
      if (!isManagers(by.role)) throw refuse("NOT_YOURS", "Only HR, IT or a manager can reset passwords.");
      const { username, role, level } = getAccount(context, personId);
      if (by.personId === personId) throw refuse("NOT_YOURS", "Someone else resets your password.");
      if ((isManagers(role) || level === "Manager") && by.role !== "MGT") {
        throw refuse("NOT_YOURS", "Only a hotel manager can reset a manager's, IT's or HR's password.");
      }
      changePerson(context, personId, () => setPassword(db, personId, hash, true));
      rememberGiver(db, personId, by.personId, now);
      endSessions(db, personId);
      clearTries(db, personId);
      return { personId, username, temporaryPassword: password };
    },
  );

  const unlockUsername = handle(contract.unlockUsername, ({ personId }, context) => {
    const { db, now, person: by, refuse } = context;
    if (by.role !== "IT" && by.role !== "MGT") throw refuse("NOT_YOURS", "Only IT or a manager unlocks a username.");
    const { username } = getAccount(context, personId);
    if (!db.prepare("SELECT 1 FROM sign_in_failures WHERE subject = ? AND locked_until > ?").get(personId, now)) {
      throw refuse("NOT_LOCKED", `${username} is not locked.`);
    }
    changePerson(context, personId, () => clearTries(db, personId));
    return {};
  });

  const setRole = handle(contract.setRole, ({ personId, role }, context) => {
    const { db, person: by, refuse } = context;
    if (by.role !== "MGT" && by.role !== "HR") throw refuse("NOT_YOURS", "Only HR or a manager can change roles.");
    const target = getAccount(context, personId);
    if (by.personId === personId) throw refuse("NOT_YOURS", "Nobody changes their own role.");
    if ((isManagers(role) || isManagers(target.role)) && by.role !== "MGT") {
      throw refuse("NOT_YOURS", "Only a manager can give the manager, IT or HR role, or take it away.");
    }
    mustBeOn(db, role, refuse);
    const { department } = ROLES[role];
    const level = role === "MGT" ? "Manager" : department === target.department ? target.level : "Staff";
    changePerson(context, personId, () => {
      db.prepare("UPDATE users SET role = ? WHERE person_id = ?").run(role, personId);
      db.prepare("UPDATE staff SET department = ?, level = ? WHERE id = ?").run(department, level, personId);
    });
    // A manager chose them for the work they did.
    if (role !== target.role) dropApprover(context, personId);
    return {};
  });

  const setLevel = handle(contract.setLevel, ({ personId, level }, context) => {
    const { db, person: by, refuse } = context;
    const target = getPerson(context, personId);
    mustManage(context, personId, target);
    if (target.role === "MGT" && by.role !== "MGT") throw refuse("NOT_YOURS", "Only a hotel manager changes a hotel manager.");
    if (level === "Manager" && by.role !== "MGT" && by.role !== "HR") {
      throw refuse("NOT_YOURS", "Only HR makes someone a manager.");
    }
    changePerson(context, personId, () => {
      db.prepare("UPDATE staff SET level = ? WHERE id = ?").run(level, personId);
    });
    return {};
  });

  const blockScreen = handle(contract.blockScreen, ({ personId, screen, isBlocked }, context) => {
    const { db, person: by, refuse } = context;
    mustManage(context, personId, getPerson(context, personId));
    const byHotel = by.role === "MGT" || by.role === "HR" ? 1 : 0;
    const isHotels = db.prepare("SELECT 1 FROM person_blocks WHERE person_id = ? AND screen = ? AND by_hotel = 1").get(personId, screen);
    if (!isBlocked && isHotels && !byHotel) {
      throw refuse("NOT_YOURS", "HR or a hotel manager closed this screen, so only they open it again.");
    }
    changePerson(context, personId, () => {
      if (isBlocked) {
        db.prepare(`INSERT INTO person_blocks (person_id, screen, by_hotel) VALUES (?, ?, ?)
                    ON CONFLICT DO UPDATE SET by_hotel = max(by_hotel, excluded.by_hotel)`).run(personId, screen, byHotel);
      } else {
        db.prepare("DELETE FROM person_blocks WHERE person_id = ? AND screen = ?").run(personId, screen);
      }
    });
    return {};
  });

  const markLeft = handle(contract.markLeft, ({ personId, lastDay, reason }, context) => {
    const { db, now, person: by, refuse } = context;
    if (by.role !== "MGT" && by.role !== "HR") throw refuse("NOT_YOURS", "Only HR or a manager can mark someone as left.");
    if (by.personId === personId) throw refuse("NOT_YOURS", "Nobody records themselves as leaving.");
    const { role } = getPerson(context, personId);
    // So a hotel always keeps a manager: only another one, who is signed in, can take one away.
    if (role && isManagers(role) && by.role !== "MGT") {
      throw refuse("NOT_YOURS", "Only a hotel manager can mark a manager, IT or HR as left.");
    }
    if (Date.parse(lastDay) > now + LATEST_AHEAD_DAYS * DAY_MS) {
      throw refuse("TOO_FAR_AHEAD", `Mark someone as left at most ${LATEST_AHEAD_DAYS} days ahead.`);
    }
    changePerson(context, personId, () => {
      db.prepare("UPDATE staff SET left_on = ?, left_reason = ? WHERE id = ?").run(lastDay, reason, personId);
    });
    endSessions(db, personId);
    return {};
  });

  return [createUser, removeNewUser, resetPassword, unlockUsername, setRole, setLevel, blockScreen, markLeft];
}
